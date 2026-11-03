'use strict';

const router = require('express').Router();
const home = require('../services/home');
const pricing = require('../services/pricing');
const { publicCache } = require('../middleware/cache');

// 6.1 Home
router.get('/home', publicCache(60), async (_req, res) => res.json(await home.build()));

// 5.1 Pricing Pulse (top bar, every page)
router.get('/pricing-pulse', publicCache(60), async (_req, res) => res.json(await pricing.pricingPulse()));
router.get('/data-sources', publicCache(300), async (_req, res) => res.json({ items: await pricing.listDataSources() }));

module.exports = router;
