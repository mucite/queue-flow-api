import { Request, Response } from 'express';
import Service from '../models/Service';

export const getServices = async (req: Request, res: Response) => {
    try {
        const services = await Service.find({ status: 'ACTIVE' });
        res.json(services);
    } catch (err: any) {
        res.status(500).json({ message: err.message });
    }
};
