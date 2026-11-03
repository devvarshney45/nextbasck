'use strict';

const router = require('express').Router();

router.use(require('./home'));
router.use(require('./reportRequests'));
router.use(require('./listings'));
router.use(require('./builders'));
router.use(require('./tools'));

module.exports = router;
