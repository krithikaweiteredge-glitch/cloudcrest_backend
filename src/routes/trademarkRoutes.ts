import { Router } from "express";
import { searchTrademarks } from "../controllers/trademarkController.js";
import {
  listActivities,
  adminListActivities,
  createActivity,
  updateActivity,
  deleteActivity,
} from "../controllers/trademarkActivityController.js";
import { authMiddleware } from "../middlewares/authMiddleware.js";
import { adminMiddleware } from "../middlewares/adminMiddleware.js";

const router = Router();

// Public: the home page's trade mark check.
router.get("/search", searchTrademarks);
router.get("/activities", listActivities);

// Admin: edit which classes each business activity maps to.
router.get("/admin/activities", authMiddleware as any, adminMiddleware as any, adminListActivities);
router.post("/admin/activities", authMiddleware as any, adminMiddleware as any, createActivity);
router.put("/admin/activities/:id", authMiddleware as any, adminMiddleware as any, updateActivity);
router.delete("/admin/activities/:id", authMiddleware as any, adminMiddleware as any, deleteActivity);

export default router;
