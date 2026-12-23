// ============================================================
//  routes/agents.js — Panel de agentes de inteligencia local
//  Acceso: solo propietario. No escribe en la base.
// ============================================================

const Router = require('express').Router;
const { listAgents, isKnownAgent, runAgent: defaultRunAgent } = require('../services/agents');

const asyncHandler = fn => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

module.exports = function agentsRoutes(db, { requireOwner, runAgent = defaultRunAgent, dbPath } = {}) {
  const router = Router();

  router.get('/', requireOwner, (req, res) => {
    res.json({ agents: listAgents() });
  });

  router.get('/:name', requireOwner, asyncHandler(async (req, res) => {
    const { name } = req.params;
    if (!isKnownAgent(name)) {
      return res.status(404).json({ error: 'Agente no encontrado', code: 'UNKNOWN_AGENT' });
    }

    const result = await runAgent(name, { dbPath, comision: req.query.comision });
    res.json(result);
  }));

  return router;
};
