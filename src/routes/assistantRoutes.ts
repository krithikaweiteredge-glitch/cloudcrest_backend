import { Router } from "express";
import { assistantChat, assistantStatus } from "../controllers/assistantController.js";
import { authMiddleware } from "../middlewares/authMiddleware.js";
import { assistantLimiter } from "../middlewares/rateLimit.js";

const router = Router();

// Signed-in customers only, like the support panel it lives in (and like fees on the service pages).
router.get("/status", authMiddleware as any, assistantStatus as any);
router.post("/chat", authMiddleware as any, assistantLimiter, assistantChat as any);

export default router;
