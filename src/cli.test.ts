import process from 'node:process';
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest';

const originalArgv = process.argv;

const mocks = vi.hoisted(() => ({
	asyncExitHook: vi.fn(),
	close: vi.fn(),
	connect: vi.fn(),
	consoleError: vi.fn(),
	consoleLog: vi.fn(),
	createInterface: vi.fn(),
	initCredentials: vi.fn(),
	processExit: vi.fn(),
	readlineClose: vi.fn(),
	createTunnel: vi.fn(),
}));

vi.mock('exit-hook', () => ({
	asyncExitHook: mocks.asyncExitHook,
}));

vi.mock('node:readline', () => ({
	createInterface: mocks.createInterface,
}));

vi.mock('./index.js', () => ({
	createTunnel: mocks.createTunnel,
}));

vi.mock('./utils/init-credentials.js', () => ({
	initCredentials: mocks.initCredentials,
}));

beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();
	process.argv = ['node', 'dist/cli.js', '--port', '3000'];

	mocks.close.mockResolvedValue(undefined);
	mocks.connect.mockResolvedValue(undefined);
	mocks.createInterface.mockReturnValue({
		close: mocks.readlineClose,
		question: vi.fn(),
	});
	mocks.createTunnel.mockResolvedValue({
		close: mocks.close,
		connect: mocks.connect,
	});
	mocks.initCredentials.mockResolvedValue('/Users/test/.tunnler/credentials.json');

	vi.spyOn(console, 'log').mockImplementation(mocks.consoleLog);
	vi.spyOn(console, 'error').mockImplementation(mocks.consoleError);
	vi.spyOn(process, 'exit').mockImplementation(code => {
		mocks.processExit(code);
		throw new Error(`process.exit:${code ?? 0}`);
	});
});

afterEach(() => {
	process.argv = originalArgv;
	vi.restoreAllMocks();
});

describe('CLI lifecycle', () => {
	it('registers one shutdown hook and closes the active tunnel once', async () => {
		await import('./cli.js');

		expect(mocks.createTunnel).toHaveBeenCalledOnce();
		expect(mocks.connect).toHaveBeenCalledOnce();
		expect(mocks.asyncExitHook).toHaveBeenCalledWith(expect.any(Function), {
			wait: 15_000,
		});

		const hook: unknown = mocks.asyncExitHook.mock.calls[0]?.[0];
		if (typeof hook !== 'function') {
			throw new TypeError('Expected async exit hook callback');
		}

		const closeHook = hook as () => Promise<void>;
		await closeHook();

		expect(mocks.close).toHaveBeenCalledOnce();
	});

	it('prints success and exits 0 after init succeeds', async () => {
		process.argv = [
			'node',
			'dist/cli.js',
			'init',
			'--apiKey',
			'api-key',
			'--accountId',
			'account-id',
			'--zone',
			'example.com',
		];

		await expect(import('./cli.js')).rejects.toThrow('process.exit:0');

		expect(mocks.initCredentials).toHaveBeenCalledWith({
			apiKey: 'api-key',
			accountId: 'account-id',
			defaultZone: 'example.com',
		});
		expect(mocks.consoleLog).toHaveBeenCalledWith('✅ Tunnler initialized successfully at /Users/test/.tunnler/credentials.json');
		expect(mocks.consoleLog).not.toHaveBeenCalledWith('❌ Failed to initialize tunnler');
		expect(mocks.readlineClose).toHaveBeenCalledOnce();
		expect(mocks.processExit).toHaveBeenCalledWith(0);
	});

	it('prints failure and exits 1 after init fails', async () => {
		const error = new Error('write failed');
		mocks.initCredentials.mockRejectedValueOnce(error);
		process.argv = [
			'node',
			'dist/cli.js',
			'init',
			'--apiKey',
			'api-key',
			'--accountId',
			'account-id',
			'--zone',
			'example.com',
		];

		await expect(import('./cli.js')).rejects.toThrow('process.exit:1');

		expect(mocks.consoleLog).toHaveBeenCalledWith('❌ Failed to initialize tunnler');
		expect(mocks.consoleLog).not.toHaveBeenCalledWith(expect.stringContaining('Tunnler initialized successfully'));
		expect(mocks.consoleError).toHaveBeenCalledWith(error);
		expect(mocks.readlineClose).toHaveBeenCalledOnce();
		expect(mocks.processExit).toHaveBeenCalledWith(1);
	});
});
