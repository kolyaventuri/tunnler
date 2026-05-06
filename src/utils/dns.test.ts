import {
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest';

const mocks = vi.hoisted(() => ({
	client: {
		dns: {
			records: {
				create: vi.fn(),
				delete: vi.fn(),
				list: vi.fn(),
			},
		},
		zones: {
			list: vi.fn(),
		},
	},
	defaultZone: 'example.com',
}));

vi.mock('../constants.js', () => ({
	getDEFAULT_ZONE: () => mocks.defaultZone,
}));

vi.mock('./cloudflare.js', () => ({
	getClient: () => mocks.client,
}));

beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();

	mocks.defaultZone = 'example.com';
	mocks.client.zones.list.mockResolvedValue({
		result: [
			{
				id: 'zone-1',
				name: 'example.com',
			},
			{
				id: 'zone-2',
				name: 'custom.com',
			},
		],
	});
	mocks.client.dns.records.list.mockResolvedValue({
		result: [],
	});
	mocks.client.dns.records.create.mockResolvedValue({
		id: 'record-1',
	});
	mocks.client.dns.records.delete.mockResolvedValue(undefined);
});

describe('DNS helpers', () => {
	it('resolves the requested zone', async () => {
		const {resolveZone} = await import('./dns.js');

		await expect(resolveZone('custom.com')).resolves.toEqual({
			id: 'zone-2',
			name: 'custom.com',
		});
	});

	it('creates a CNAME in the resolved zone', async () => {
		const {createRecord} = await import('./dns.js');
		const zone = {
			id: 'zone-1',
			name: 'example.com',
		};

		await createRecord({
			zone,
			name: 'app',
			content: 'tunnel-1.cfargotunnel.com',
		});

		expect(mocks.client.dns.records.create).toHaveBeenCalledWith({
			zone_id: 'zone-1',
			name: 'app',
			content: 'tunnel-1.cfargotunnel.com',
			ttl: 600,
			type: 'CNAME',
			proxied: true,
		});
	});

	it('throws instead of overwriting an existing DNS record', async () => {
		const {createRecord} = await import('./dns.js');
		const zone = {
			id: 'zone-1',
			name: 'example.com',
		};
		mocks.client.dns.records.list.mockResolvedValueOnce({
			result: [
				{
					id: 'existing-record',
					name: 'app.example.com',
					type: 'CNAME',
				},
			],
		});

		await expect(createRecord({
			zone,
			name: 'app',
			content: 'tunnel-1.cfargotunnel.com',
		})).rejects.toThrow('DNS record app.example.com already exists');
		expect(mocks.client.dns.records.create).not.toHaveBeenCalled();
	});

	it('deletes by the stored zone id and ignores missing records', async () => {
		const {deleteRecord} = await import('./dns.js');
		const zone = {
			id: 'zone-1',
			name: 'example.com',
		};
		mocks.client.dns.records.delete.mockRejectedValueOnce({status: 404});

		await expect(deleteRecord({id: 'record-1', zone})).resolves.toBeUndefined();

		expect(mocks.client.dns.records.delete).toHaveBeenCalledWith('record-1', {
			zone_id: 'zone-1',
		});
	});
});
