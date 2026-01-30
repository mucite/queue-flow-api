import { Request, Response } from 'express';
import Appointment from '../models/Appointment.js';

interface AuthRequest extends Request { user?: any }

export const createAppointment = async (req: AuthRequest, res: Response) => {
    const { appointmentDate, serviceId } = req.body;
    const count = await Appointment.countDocuments({ appointmentDate });
    const appointment = await Appointment.create({
        userId: req.user.id,
        serviceId,
        appointmentDate,
        queueNumber: count+1
    });
    res.json(appointment);
};

export const todayAppointments = async (req: AuthRequest, res: Response) => {
    const { date } = req.query;
    const list = await Appointment.find({ appointmentDate: date as string });
    res.json(list);
};

export const serveAppointment = async (req: AuthRequest, res: Response) => {
    const appointment = await Appointment.findByIdAndUpdate(req.params.id, { status:'SERVING' }, { new:true });
    res.json(appointment);
};

export const completeAppointment = async (req: AuthRequest, res: Response) => {
    const appointment = await Appointment.findByIdAndUpdate(req.params.id, { status:'COMPLETED' }, { new:true });
    res.json(appointment);
};
