import { Response } from 'express';

type Client = {
    id: string;
    userId: string;
    role: string;
    res: Response;
};

const clients = new Map<string, Client>();

const writeEvent = (client: Client, event: string, payload: any) => {
    try {
        if (client.res.writableEnded || client.res.destroyed) {
            return false;
        }
        client.res.write(`event: ${event}\n`);
        client.res.write(`data: ${JSON.stringify(payload)}\n\n`);
        return true;
    } catch (error) {
        console.error('Failed to write SSE event:', error);
        return false;
    }
};

export const addClient = (userId: string, role: string, res: Response) => {
    const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    clients.set(id, { id, userId, role, res });
    return id;
};

export const removeClient = (id: string) => {
    clients.delete(id);
};

export const sendToRole = (role: string, event: string, payload: any) => {
    Array.from(clients.values()).forEach((client) => {
        if (client.role === role) {
            writeEvent(client, event, payload);
        }
    });
};

export const sendToUser = (userId: string, event: string, payload: any) => {
    Array.from(clients.values()).forEach((client) => {
        if (client.userId === userId) {
            writeEvent(client, event, payload);
        }
    });
};
