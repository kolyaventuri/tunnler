import {type ChildProcess, spawn} from 'node:child_process';
import chalk from 'chalk';
import {
	type DnsZone,
	createRecord,
	deleteRecord,
	resolveZone,
} from './utils/dns.js';
import {throwIfNotInit} from './utils/throw-if-not-init.js';
import {create as createTunnel, attach as attachTunnel, destroy as destroyTunnel} from './utils/tunnel.js';
import {uuid} from './utils/uuid.js';

const TERMINATE_TIMEOUT_MS = 2000;
const KILL_TIMEOUT_MS = 2000;

type TunnelOptions = {
	port: number;
	subdomain?: string;
	service?: string;
	zone?: string;
};

type Tunnel = {
	recordId: string;
	token: string;
	tunnelId: string;
	connect: () => Promise<void>;
	close: () => Promise<void>;
};

const tunnels = new Map<string, Tunnel>();

export const create = async (options: TunnelOptions): Promise<Tunnel> => {
	throwIfNotInit();

	const subdomain = options.subdomain ?? uuid();
	const service = options.service ?? 'http://localhost';
	const zone = await resolveZone(options.zone);
	const domain = `${subdomain}.${zone.name}`;

	let tunnelId: string | undefined;
	let recordId: string | undefined;

	try {
		const tunnel = await createTunnel(subdomain);
		const {token} = tunnel;
		tunnelId = tunnel.tunnelId;

		if (!token) {
			throw new Error('Failed to create tunnel');
		}

		await attachTunnel({
			tunnelId,
			domain,
			service: `${service}:${options.port}`,
		});

		const hostname = `${tunnelId}.cfargotunnel.com`;
		const record = await createRecord({
			zone,
			name: subdomain,
			content: hostname,
		});

		recordId = record.id;

		const managedTunnel = createManagedTunnel({
			recordId,
			token,
			tunnelId,
			zone,
			domain,
			service,
			port: options.port,
		});

		tunnels.set(tunnelId, managedTunnel);
		return managedTunnel;
	} catch (error: unknown) {
		await cleanupCreatedResources({recordId, tunnelId, zone});
		throw error;
	}
};

type ManagedTunnelOptions = {
	recordId: string;
	token: string;
	tunnelId: string;
	zone: DnsZone;
	domain: string;
	service: string;
	port: number;
};

const createManagedTunnel = (options: ManagedTunnelOptions): Tunnel => {
	const {recordId, token, tunnelId, zone, domain, service, port} = options;

	let child: ChildProcess | undefined;
	let unexpectedExitHandler: ((code?: number, signal?: NodeJS.Signals) => void) | undefined;
	let connectPromise: Promise<void> | undefined;
	let closingPromise: Promise<void> | undefined;
	let recordDeleted = false;
	let tunnelDeleted = false;
	let closeLogged = false;

	const cleanupRemoteResources = async () => {
		if (!recordDeleted) {
			await deleteRecord({id: recordId, zone});
			recordDeleted = true;
		}

		if (!tunnelDeleted) {
			await destroyTunnel(tunnelId);
			tunnelDeleted = true;
		}
	};

	const stopChild = async () => {
		const activeChild = child;
		if (!activeChild) {
			return;
		}

		if (unexpectedExitHandler) {
			activeChild.off('exit', unexpectedExitHandler);
			unexpectedExitHandler = undefined;
		}

		if (!hasChildExited(activeChild)) {
			activeChild.kill('SIGTERM');
			const exitedAfterTerminate = await waitForChildExit(activeChild, TERMINATE_TIMEOUT_MS);

			if (!exitedAfterTerminate && !hasChildExited(activeChild)) {
				activeChild.kill('SIGKILL');
				const exitedAfterKill = await waitForChildExit(activeChild, KILL_TIMEOUT_MS);

				if (!exitedAfterKill && !hasChildExited(activeChild)) {
					throw new Error('Failed to stop cloudflared process');
				}
			}
		}

		if (child === activeChild) {
			child = undefined;
		}
	};

	const closeInternal = async () => {
		await waitForConnectToSettle(connectPromise);
		await stopChild();
		await cleanupRemoteResources();
		tunnels.delete(tunnelId);

		if (!closeLogged) {
			closeLogged = true;
			console.log(`${chalk.yellow('[Tunnel] Connection closed')}\n`);
		}
	};

	const close = async () => {
		if (closingPromise) {
			return closingPromise;
		}

		closingPromise = runClose(closeInternal, () => {
			closingPromise = undefined;
		});

		return closingPromise;
	};

	const connectInternal = async () => {
		child = await connectCloudflared(token);

		if (closingPromise !== undefined || tunnelDeleted) {
			return;
		}

		unexpectedExitHandler = (code, signal) => {
			child = undefined;

			if ((typeof code === 'number' && code !== 0) || signal) {
				console.error(`Cloudflared exited unexpectedly: ${formatChildExit(code, signal)}`);
			}

			void logCloseFailure(close);
		};

		child.once('exit', unexpectedExitHandler);

		const fullService = `${service}:${port}`;
		let message = `${chalk.green('[Tunnel] Connection established')}\n`;
		message += `${chalk.blueBright(domain)} -> ${chalk.yellow(fullService)}`;

		console.log(message);
	};

	const connect = async () => {
		if (tunnelDeleted) {
			throw new Error('Tunnel has already been closed');
		}

		if (closingPromise) {
			throw new Error('Cannot connect tunnel while it is closing');
		}

		if (child && !hasChildExited(child)) {
			return;
		}

		if (connectPromise) {
			return connectPromise;
		}

		connectPromise = runConnect(connectInternal, () => {
			connectPromise = undefined;
		});

		return connectPromise;
	};

	return {
		recordId,
		token,
		tunnelId,
		connect,
		close,
	};
};

type CleanupCreatedResourcesOptions = {
	recordId?: string;
	tunnelId?: string;
	zone: DnsZone;
};

const cleanupCreatedResources = async (options: CleanupCreatedResourcesOptions) => {
	const cleanupErrors: unknown[] = [];

	if (options.recordId) {
		try {
			await deleteRecord({id: options.recordId, zone: options.zone});
		} catch (error: unknown) {
			cleanupErrors.push(error);
		}
	}

	if (options.tunnelId) {
		try {
			await destroyTunnel(options.tunnelId);
		} catch (error: unknown) {
			cleanupErrors.push(error);
		}
	}

	if (cleanupErrors.length > 0) {
		console.error(new AggregateError(cleanupErrors, 'Failed to clean up partially created tunnel'));
	}
};

const hasChildExited = (child: ChildProcess) =>
	(child.exitCode !== null && child.exitCode !== undefined)
	|| (child.signalCode !== null && child.signalCode !== undefined);

const runClose = async (closeInternal: () => Promise<void>, onError: () => void) => {
	try {
		await closeInternal();
	} catch (error: unknown) {
		onError();
		throw error;
	}
};

const runConnect = async (connectInternal: () => Promise<void>, onSettled: () => void) => {
	try {
		await connectInternal();
	} finally {
		onSettled();
	}
};

const waitForConnectToSettle = async (connectPromise?: Promise<void>) => {
	if (!connectPromise) {
		return;
	}

	try {
		await connectPromise;
	} catch {
		// Startup failure is reported by connect(); close() should still clean remote resources.
	}
};

const logCloseFailure = async (close: () => Promise<void>) => {
	try {
		await close();
	} catch (error: unknown) {
		console.error(error);
	}
};

const waitForChildExit = async (child: ChildProcess, timeoutMs: number) => {
	if (hasChildExited(child)) {
		return true;
	}

	let timer: NodeJS.Timeout | undefined;
	let didExit = false;
	let onExit: (() => void) | undefined;

	const exitPromise = new Promise<true>(resolve => {
		onExit = () => {
			didExit = true;
			resolve(true);
		};

		child.once('exit', onExit);
	});

	const timeoutPromise = new Promise<false>(resolve => {
		timer = setTimeout(() => {
			resolve(false);
		}, timeoutMs);
	});

	const result = await Promise.race([exitPromise, timeoutPromise]);

	if (timer) {
		clearTimeout(timer);
	}

	if (!didExit && onExit) {
		child.off('exit', onExit);
	}

	return result;
};

const connectCloudflared = async (token: string) => {
	throwIfNotInit();

	const child = spawn('cloudflared', ['tunnel', 'run', '--token', token], {
		stdio: 'ignore',
	});

	return new Promise<ChildProcess>((resolve, reject) => {
		const cleanup = () => {
			child.off('spawn', handleSpawn);
			child.off('error', handleError);
		};

		const handleSpawn = () => {
			cleanup();
			resolve(child);
		};

		const handleError = (error: Error) => {
			cleanup();
			reject(new Error(`Failed to start cloudflared: ${error.message}`, {cause: error}));
		};

		child.once('spawn', handleSpawn);
		child.once('error', handleError);
	});
};

const formatChildExit = (code?: number, signal?: NodeJS.Signals) => {
	if (typeof code === 'number') {
		return `exit code ${code}`;
	}

	if (signal) {
		return `signal ${signal}`;
	}

	return 'unknown exit status';
};
