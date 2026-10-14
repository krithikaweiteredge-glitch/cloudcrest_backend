import { Router } from "express";
import { searchTrademarks } from "../controllers/trademarkController.js";

const router = Router();

router.get("/search", searchTrademarks);

export default router;
