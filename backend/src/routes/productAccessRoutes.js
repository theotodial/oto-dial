import express from "express";
import { loadProductAccess } from "../services/productAccessService.js";

const router = express.Router();

router.get("/", async (req, res) => {
  try {
    const access = await loadProductAccess(req.userId);
    res.json({ success: true, ...access });
  } catch (err) {
    res.status(500).json({ success: false, error: "Failed to load product access" });
  }
});

export default router;
