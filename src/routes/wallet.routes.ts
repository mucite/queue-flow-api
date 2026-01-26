import { Router } from 'express';
import auth from '../middleware/auth';
import { getWallet, topUpWallet, createTopUpRequest, listTopUpRequests, approveTopUpRequest, declineTopUpRequest, listBookingFeeRequests, approveBookingFeeRequest, approveBookingFeeMonth, declineBookingFeeRequest, listPenaltyRequests, approvePenaltyRequest, declinePenaltyRequest, listWalletTransactions } from '../controllers/wallet.controller';
import role from '../middleware/role';

const router = Router();

router.get('/', auth, getWallet);
router.post('/topup', auth, topUpWallet);
router.post('/topup-request', auth, createTopUpRequest);
router.get('/topup-requests', auth, listTopUpRequests);
router.get('/transactions', auth, listWalletTransactions);
router.patch('/topup-requests/:id/approve', auth, role('ADMIN'), approveTopUpRequest);
router.patch('/topup-requests/:id/decline', auth, role('ADMIN'), declineTopUpRequest);
router.get('/booking-fee-requests', auth, role('ADMIN'), listBookingFeeRequests);
router.patch('/booking-fee-requests/:id/approve', auth, role('ADMIN'), approveBookingFeeRequest);
router.post('/booking-fee-requests/approve-month', auth, role('ADMIN'), approveBookingFeeMonth);
router.patch('/booking-fee-requests/:id/decline', auth, role('ADMIN'), declineBookingFeeRequest);
router.get('/penalty-requests', auth, role('ADMIN'), listPenaltyRequests);
router.patch('/penalty-requests/:id/approve', auth, role('ADMIN'), approvePenaltyRequest);
router.patch('/penalty-requests/:id/decline', auth, role('ADMIN'), declinePenaltyRequest);

export default router;
