import {
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest';

const mocks = vi.hoisted(() => ({
	client: {
		zeroTrust: {
			tunnels: {
				cloudflared: {
					create: vi.fn(),
					delete: vi.fn(),
					list: vi.fn(),
					token: {
						get: vi.fn(),
					},
					configurations: {
						update: vi.fn(),
					},
				},
			},
		},
	},
}));

const page = <T>(items: T[], result: T[] = items) => ({
	result,
	async * [Symbol.asyncIterator]() {
		yield * items;
	},
});

vi.mock('../constants.js', () => ({
	getCLOUDFLARE_ACCOUNT_ID: () => 'account-id',
}));

vi.mock('./cloudflare.js', () => ({
	getClient: () => mocks.client,
}));

beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();

	mocks.client.zeroTrust.tunnels.cloudflared.list.mockReturnValue(page([]));
	mocks.client.zeroTrust.tunnels.cloudflared.create.mockResolvedValue({
		id: 'tunnel-1',
	});
	mocks.client.zeroTrust.tunnels.cloudflared.token.get.mockResolvedValue('token-1');
	mocks.client.zeroTrust.tunnels.cloudflared.delete.mockResolvedValue(undefined);
	mocks.client.zeroTrust.tunnels.cloudflared.configurations.update.mockResolvedValue(undefined);
});

describe('Cloudflare tunnel helpers', () => {
	it('throws on existing tunnels across paginated results', async () => {
		const {create} = await import('./tunnel.js');
		mocks.client.zeroTrust.tunnels.cloudflared.list.mockReturnValueOnce(page([
			{
				id: 'existing-tunnel',
				name: 'app',
			},
		], []));

		await expect(create('app')).rejects.toThrow('Tunnel app already exists');
		expect(mocks.client.zeroTrust.tunnels.cloudflared.create).not.toHaveBeenCalled();
	});

	it('ignores not-found errors when destroying a tunnel', async () => {
		const {destroy} = await import('./tunnel.js');
		mocks.client.zeroTrust.tunnels.cloudflared.delete.mockRejectedValueOnce({
			status: 404,
		});

		await expect(destroy('tunnel-1')).resolves.toBeUndefined();
		expect(mocks.client.zeroTrust.tunnels.cloudflared.delete).toHaveBeenCalledWith('tunnel-1', {
			account_id: 'account-id',
		});
	});

	it('still rethrows non-404 destroy errors', async () => {
		const {destroy} = await import('./tunnel.js');
		const error = new Error('Cloudflare failed');
		mocks.client.zeroTrust.tunnels.cloudflared.delete.mockRejectedValueOnce(error);

		await expect(destroy('tunnel-1')).rejects.toThrow(error);
	});
});
