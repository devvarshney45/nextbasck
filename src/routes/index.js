'use strict';

const router = require('express').Router();

router.use(require('./home'));
router.use(require('./reportRequests'));
router.use(require('./listings'));
router.use(require('./builders'));
router.use(require('./tools'));
router.use(require('./publicPages'));
router.use(require('./payments'));
router.use(require('./reports'));
router.use(require('./account'));
router.use(require('./seo'));
router.use('/cms/auth', require('./cmsAuth'));
router.use('/cms', require('./cms'));
router.use('/admin', require('./adminOps'));

module.exports = router;
