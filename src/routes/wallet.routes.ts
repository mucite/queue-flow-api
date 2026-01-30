import { Router } from 'express';
import auth from '../middleware/auth.js';
import { getWallet, getDebt, forgiveDebt, listWalletTransactions } from '../controllers/wallet.controller.js';
import role from '../middleware/role.js';

const router = Router();

router.get('/', auth, getWallet);
router.get('/debt', auth, getDebt);
router.post('/forgive-debt', auth, role('ADMIN', 'STAFF'), forgiveDebt);
router.get('/transactions', auth, listWalletTransactions);

// @deprecated - All payments now go through Chapa (/api/payments/initialize-payment)
// Top-up requests removed - no longer needed with automatic Chapa payment processing

// @deprecated - Booking fees now charged immediately via Chapa
// @deprecated - Penalties now added as debt immediately
// These routes are kept commented for reference during migration
// router.get('/booking-fee-requests', auth, role('ADMIN'), listBookingFeeRequests);
// router.patch('/booking-fee-requests/:id/approve', auth, role('ADMIN'), approveBookingFeeRequest);
// router.post('/booking-fee-requests/approve-month', auth, role('ADMIN'), approveBookingFeeMonth);
// router.patch('/booking-fee-requests/:id/decline', auth, role('ADMIN'), declineBookingFeeRequest);
// router.get('/penalty-requests', auth, role('ADMIN'), listPenaltyRequests);
// router.patch('/penalty-requests/:id/approve', auth, role('ADMIN'), approvePenaltyRequest);
// router.patch('/penalty-requests/:id/decline', auth, role('ADMIN'), declinePenaltyRequest);

export default router;