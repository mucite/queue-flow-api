import { Response } from 'express';

type Client = {
    id: string;
    serviceIds: string[];
    res: Response;
};

const clients = new Map<string, Client>();

const writeEvent = (client: Client, event: string, payload: any) => {
    try {
        if (client.res.writableEnded || client.res.destroyed) {
            return false;
        }
        client.res.write(`event: ${event}
`);
        client.res.write(`data: ${JSON.stringify(payload)}

`);
        return true;
    } catch (error) {
        console.error('Failed to write SSE event:', error);
        return false;
    }
};

export const addPublicClient = (serviceIds: string[], res: Response) => {
    const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const normalized = Array.from(new Set(serviceIds.map(String)));
    clients.set(id, { id, serviceIds: normalized, res });
    return id;
};

export const removePublicClient = (id: string) => {
    clients.delete(id);
};

export const sendQueueUpdate = (serviceId: string) => {
    for (const client of clients.values()) {
        if (client.serviceIds.includes(serviceId)) {
            writeEvent(client, 'queue-updated', { serviceId });
        }
    }
};
