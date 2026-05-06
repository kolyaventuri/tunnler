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
	createInterface: vi.fn(),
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

beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();
	process.argv = ['node', 'dist/cli.js', '--port', '3000'];

	mocks.close.mockResolvedValue(undefined);
	mocks.connect.mockResolvedValue(undefined);
	mocks.createInterface.mockReturnValue({
		close: vi.fn(),
		question: vi.fn(),
	});
	mocks.createTunnel.mockResolvedValue({
		close: mocks.close,
		connect: mocks.connect,
	});
});

afterEach(() => {
	process.argv = originalArgv;
});

describe('CLI lifecycle', () => {
	it('registers one shutdown hook and closes the active tunnel once', async () => {
		await import('./cli.js');

		expect(mocks.createTunnel).toHaveBeenCalledOnce();
		expect(mocks.connect).toHaveBeenCalledOnce();
		expect(mocks.asyncExitHook).toHaveBeenCalledOnce();

		const hook: unknown = mocks.asyncExitHook.mock.calls[0]?.[0];
		if (typeof hook !== 'function') {
			throw new TypeError('Expected async exit hook callback');
		}

		const closeHook = hook as () => Promise<void>;
		await closeHook();

		expect(mocks.close).toHaveBeenCalledOnce();
	});
});
