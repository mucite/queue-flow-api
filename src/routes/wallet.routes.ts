import { Router } from 'express';
import auth from '../middleware/auth.js';
import { getWallet, getDebt, forgiveDebt, listWalletTransactions } from '../controllers/wallet.controller.js';
import role from '../middleware/role.js';

const router = Router();

router.get('/', auth, getWallet);
router.get('/debt', auth, getDebt);
router.post('/forgive-debt', auth, role('ADMIN', 'STAFF'), forgiveDebt);
router.get('/transactions', auth, listWalletTransactions);

export default router;