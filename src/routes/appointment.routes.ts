import { Router } from 'express';
import { createAppointment, todayAppointments, serveAppointment, requeueAppointment, completeAppointment, getAllAppointments, missAppointment, releaseAppointment, cancelAppointment, getAvailability } from '../controllers/appointment.controller.js';
import auth from '../middleware/auth.js';
import role from '../middleware/role.js';
import { checkCanBookAppointment } from '../middleware/subscriptionLimits.js';

const router = Router();
router.post('/', auth, checkCanBookAppointment, createAppointment);
router.get('/', auth, getAllAppointments);
router.get('/availability', auth, getAvailability);
router.get('/today', auth, todayAppointments);
router.patch('/:id/cancel', auth, role('CUSTOMER'), cancelAppointment);
router.patch('/:id/serve', auth, role('STAFF'), serveAppointment);
router.patch('/:id/requeue', auth, role('STAFF'), requeueAppointment);
router.patch('/:id/complete', auth, role('STAFF'), completeAppointment);
router.patch('/:id/miss', auth, role('STAFF'), missAppointment);
router.patch('/:id/release', auth, role('STAFF', 'ADMIN'), releaseAppointment);

export default router;
