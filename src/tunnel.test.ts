import {EventEmitter} from 'node:events';
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest';

// ChildProcess is EventEmitter-based, so the fake mirrors that API.
// eslint-disable-next-line unicorn/prefer-event-target
class FakeChildProcess extends EventEmitter {
	public killed = false;
	public exitCode?: number;
	public signalCode?: NodeJS.Signals;
	public ignoreTerminate = false;
	public readonly signals: NodeJS.Signals[] = [];

	public kill(signal: NodeJS.Signals = 'SIGTERM') {
		this.killed = true;
		this.signals.push(signal);

		if (signal === 'SIGTERM' && this.ignoreTerminate) {
			return true;
		}

		queueMicrotask(() => {
			this.exitWithSignal(signal);
		});

		return true;
	}

	public spawn() {
		this.emit('spawn');
	}

	public failStartup(error = new Error('spawn failed')) {
		this.emit('error', error);
	}

	public exitWithCode(code: number) {
		this.exitCode = code;
		this.emit('exit', code);
	}

	public exitWithSignal(signal: NodeJS.Signals) {
		this.signalCode = signal;
		this.emit('exit', undefined, signal);
	}
}

const mocks = vi.hoisted(() => ({
	attachTunnel: vi.fn(),
	consoleError: vi.fn(),
	consoleLog: vi.fn(),
	createRecord: vi.fn(),
	createTunnel: vi.fn(),
	defaultZone: 'example.com',
	deleteRecord: vi.fn(),
	destroyTunnel: vi.fn(),
	execSync: vi.fn(),
	resolveZone: vi.fn(),
	spawn: vi.fn(),
}));

vi.mock('node:child_process', () => ({
	execSync: mocks.execSync,
	spawn: mocks.spawn,
}));

vi.mock('./constants.js', () => ({
	getCLOUDFLARE_ACCOUNT_ID: () => 'account-id',
	getCLOUDFLARE_API_KEY: () => 'api-key',
	getDEFAULT_ZONE: () => mocks.defaultZone,
}));

vi.mock('./utils/dns.js', () => ({
	createRecord: mocks.createRecord,
	deleteRecord: mocks.deleteRecord,
	resolveZone: mocks.resolveZone,
}));

vi.mock('./utils/tunnel.js', () => ({
	attach: mocks.attachTunnel,
	create: mocks.createTunnel,
	destroy: mocks.destroyTunnel,
}));

const defaultZone = {
	id: 'zone-example.com',
	name: 'example.com',
};

const customZone = {
	id: 'zone-custom.com',
	name: 'custom.com',
};

let spawnedChildren: FakeChildProcess[] = [];

const getSpawnedChild = () => {
	const child = spawnedChildren.at(-1);
	if (!child) {
		throw new Error('Expected cloudflared child process to be spawned');
	}

	return child;
};

const importCreate = async () => {
	const {create} = await import('./tunnel.js');
	return create;
};

const createSubject = async (options: {zone?: string} = {}) => {
	const create = await importCreate();

	return create({
		port: 3000,
		subdomain: 'app',
		...options,
	});
};

beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();
	spawnedChildren = [];

	mocks.execSync.mockReturnValue(undefined);
	mocks.resolveZone.mockImplementation(async (name?: string) => name === 'custom.com' ? customZone : defaultZone);
	mocks.createTunnel.mockResolvedValue({
		token: 'token-1',
		tunnelId: 'tunnel-1',
	});
	mocks.attachTunnel.mockResolvedValue(undefined);
	mocks.createRecord.mockResolvedValue({
		id: 'record-1',
	});
	mocks.deleteRecord.mockResolvedValue(undefined);
	mocks.destroyTunnel.mockResolvedValue(undefined);
	mocks.spawn.mockImplementation(() => {
		const child = new FakeChildProcess();
		spawnedChildren.push(child);
		queueMicrotask(() => {
			child.spawn();
		});

		return child;
	});

	vi.spyOn(console, 'log').mockImplementation(mocks.consoleLog);
	vi.spyOn(console, 'error').mockImplementation(mocks.consoleError);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('createTunnel teardown', () => {
	it('cleans up owned Cloudflare resources when closed before connect', async () => {
		const tunnel = await createSubject();

		await tunnel.close();

		expect(mocks.spawn).not.toHaveBeenCalled();
		expect(mocks.deleteRecord).toHaveBeenCalledWith({id: 'record-1', zone: defaultZone});
		expect(mocks.destroyTunnel).toHaveBeenCalledWith('tunnel-1');
	});

	it('waits for cloudflared to exit before deleting remote resources', async () => {
		const tunnel = await createSubject();
		await tunnel.connect();
		const child = getSpawnedChild();
		child.ignoreTerminate = true;

		const closePromise = tunnel.close();
		await Promise.resolve();

		expect(child.signals).toEqual(['SIGTERM']);
		expect(mocks.deleteRecord).not.toHaveBeenCalled();

		child.exitWithSignal('SIGTERM');
		await closePromise;

		expect(mocks.deleteRecord).toHaveBeenCalledOnce();
		expect(mocks.destroyTunnel).toHaveBeenCalledOnce();
	});

	it('deduplicates concurrent close calls', async () => {
		const tunnel = await createSubject();

		await Promise.all([
			tunnel.close(),
			tunnel.close(),
		]);

		expect(mocks.deleteRecord).toHaveBeenCalledOnce();
		expect(mocks.destroyTunnel).toHaveBeenCalledOnce();
	});

	it('waits for in-progress connect before closing resources', async () => {
		mocks.spawn.mockImplementationOnce(() => {
			const child = new FakeChildProcess();
			spawnedChildren.push(child);
			return child;
		});
		const tunnel = await createSubject();

		const connectPromise = tunnel.connect();
		const closePromise = tunnel.close();
		const child = getSpawnedChild();

		expect(mocks.deleteRecord).not.toHaveBeenCalled();

		child.spawn();
		await Promise.all([
			connectPromise,
			closePromise,
		]);

		expect(child.signals).toEqual(['SIGTERM']);
		expect(mocks.deleteRecord).toHaveBeenCalledOnce();
		expect(mocks.destroyTunnel).toHaveBeenCalledOnce();
	});

	it('uses SIGKILL when cloudflared ignores SIGTERM', async () => {
		vi.useFakeTimers();
		const tunnel = await createSubject();
		await tunnel.connect();
		const child = getSpawnedChild();
		child.ignoreTerminate = true;

		const closePromise = tunnel.close();
		await vi.advanceTimersByTimeAsync(2000);
		await closePromise;

		expect(child.signals).toEqual(['SIGTERM', 'SIGKILL']);
		expect(mocks.deleteRecord).toHaveBeenCalledOnce();
		expect(mocks.destroyTunnel).toHaveBeenCalledOnce();
	});

	it('can retry remote cleanup after a partial close failure', async () => {
		const tunnel = await createSubject();
		mocks.destroyTunnel.mockRejectedValueOnce(new Error('Cloudflare delete failed'));

		await expect(tunnel.close()).rejects.toThrow('Cloudflare delete failed');
		await tunnel.close();

		expect(mocks.deleteRecord).toHaveBeenCalledOnce();
		expect(mocks.destroyTunnel).toHaveBeenCalledTimes(2);
	});

	it('passes the requested zone through ingress and DNS creation', async () => {
		await createSubject({zone: 'custom.com'});

		expect(mocks.resolveZone).toHaveBeenCalledWith('custom.com');
		expect(mocks.attachTunnel).toHaveBeenCalledWith({
			tunnelId: 'tunnel-1',
			domain: 'app.custom.com',
			service: 'http://localhost:3000',
		});
		expect(mocks.createRecord).toHaveBeenCalledWith({
			zone: customZone,
			name: 'app',
			content: 'tunnel-1.cfargotunnel.com',
		});
	});

	it('logs and cleans up after an unexpected cloudflared exit', async () => {
		const tunnel = await createSubject();
		await tunnel.connect();
		const child = getSpawnedChild();

		child.exitWithCode(1);

		await vi.waitFor(() => {
			expect(mocks.destroyTunnel).toHaveBeenCalledWith('tunnel-1');
		});
		expect(mocks.consoleError).toHaveBeenCalledWith('Cloudflared exited unexpectedly: exit code 1');
	});

	it('rejects connect when cloudflared fails to start', async () => {
		mocks.spawn.mockImplementationOnce(() => {
			const child = new FakeChildProcess();
			spawnedChildren.push(child);
			queueMicrotask(() => {
				child.failStartup();
			});

			return child;
		});
		const tunnel = await createSubject();

		await expect(tunnel.connect()).rejects.toThrow('Failed to start cloudflared: spawn failed');
	});
});
