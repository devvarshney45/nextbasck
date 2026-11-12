'use strict';

const router = require('express').Router();

router.use(require('./auth'));
router.use(require('./requests'));
router.use(require('./research'));
router.use(require('./reports'));
router.use(require('./catalog'));
router.use(require('./dataSources'));
router.use(require('./content'));
router.use(require('./enquiries'));
router.use(require('./config'));
router.use(require('./payments'));
router.use(require('./analytics'));
router.use(require('./auditLogs'));
router.use('/system', require('./system'));

module.exports = router;
