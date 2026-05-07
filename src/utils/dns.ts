import {getDEFAULT_ZONE} from '../constants.js';
import {getClient} from './cloudflare.js';

export type DnsZone = {
	id: string;
	name: string;
};

type CloudflareApiError = {
	status?: number;
	statusCode?: number;
	code?: number | string;
};

const isNotFoundError = (error: unknown) => {
	const cloudflareError = error as CloudflareApiError;
	return cloudflareError.status === 404
		|| cloudflareError.statusCode === 404
		|| cloudflareError.code === 404
		|| cloudflareError.code === 'not_found';
};

export const resolveZone = async (name = getDEFAULT_ZONE()): Promise<DnsZone> => {
	if (!name) {
		throw new Error('DEFAULT_ZONE is not set');
	}

	const client = getClient();
	for await (const zone of client.zones.list()) {
		if (zone.name === name && zone.id) {
			return {
				id: zone.id,
				name,
			};
		}
	}

	throw new Error(`Zone ${name} not found`);
};

export const getRecords = async (zone: DnsZone) => {
	const client = getClient();
	const records = [];

	for await (const record of client.dns.records.list({
		zone_id: zone.id,
	})) {
		records.push(record);
	}

	return records;
};

type CreateRecordOptions = {
	zone: DnsZone;
	name: string;
	content: string;
};

export const createRecord = async (options: CreateRecordOptions) => {
	const records = await getRecords(options.zone);
	const fqdn = `${options.name}.${options.zone.name}`;
	const existingRecord = records.find(record => record.name === fqdn);
	const client = getClient();

	if (existingRecord) {
		throw new Error(`DNS record ${fqdn} already exists`);
	}

	return client.dns.records.create({
		zone_id: options.zone.id,
		name: options.name,
		content: options.content,
		ttl: 600,
		type: 'CNAME',
		proxied: true,
	});
};

type DeleteRecordOptions = {
	id: string;
	zone: DnsZone;
};

export const deleteRecord = async (options: DeleteRecordOptions) => {
	const client = getClient();

	try {
		await client.dns.records.delete(options.id, {
			zone_id: options.zone.id,
		});
	} catch (error: unknown) {
		if (isNotFoundError(error)) {
			return;
		}

		throw error;
	}
};
