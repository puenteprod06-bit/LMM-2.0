'use strict';

const EventEmitter = require('events');
const request = require('supertest');
const { buildTestApp } = require('./helpers/testApp');
const agentsService = require('../services/agents');

function fakeSpawn({ code = 0, stdout = '', stderr = '', error = null } = {}) {
  return jest.fn(() => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = jest.fn();

    process.nextTick(() => {
      if (stdout) child.stdout.emit('data', Buffer.from(stdout));
      if (stderr) child.stderr.emit('data', Buffer.from(stderr));
      if (error) child.emit('error', error);
      else child.emit('close', code);
    });

    return child;
  });
}

describe('Agentes — servicio y API', () => {
  test('expone la whitelist de agentes', () => {
    const names = agentsService.listAgents().map(a => a.name);
    expect(names).toEqual(expect.arrayContaining([
      'pedido_sugerido', 'costo_por_plato', 'demanda',
      'turnos', 'comisiones_delivery', 'reputacion'
    ]));
    expect(agentsService.isKnownAgent('demanda')).toBe(true);
    expect(agentsService.isKnownAgent('../server')).toBe(false);
  });

  test('runAgent parsea el JSON del agente y usa cwd=agents', async () => {
    const payload = { agente: 'demanda', resumen: 'ok', hallazgos: [], estado: 'ok' };
    const spawnFn = fakeSpawn({ stdout: JSON.stringify(payload) });

    const result = await agentsService.runAgent('demanda', {
      dbPath: 'C:/tmp/test.sqlite',
      spawnFn
    });

    expect(result).toEqual(payload);
    expect(spawnFn).toHaveBeenCalledTimes(1);
    const [cmd, args, opts] = spawnFn.mock.calls[0];
    expect(cmd).toBe(agentsService.getPythonCommand());
    expect(args[0]).toContain('agents');
    expect(args[1]).toBe('--db');
    expect(args[2]).toBe('C:/tmp/test.sqlite');
    expect(opts.cwd).toBe(agentsService.AGENTS_DIR);
  });

  test('runAgent rechaza salida inválida', async () => {
    const spawnFn = fakeSpawn({ stdout: 'no es json' });
    await expect(agentsService.runAgent('turnos', { spawnFn }))
      .rejects.toHaveProperty('code', 'AGENT_BAD_OUTPUT');
  });

  test('runAgent rechaza agentes fuera de la whitelist', async () => {
    await expect(agentsService.runAgent('../server'))
      .rejects.toHaveProperty('code', 'UNKNOWN_AGENT');
  });

  test('GET /api/agents requiere sesión de propietario', async () => {
    const { app } = buildTestApp({ withOwnerSession: true });
    const res = await request(app).get('/api/agents');
    expect(res.status).toBe(200);
    expect(res.body.agents.some(a => a.name === 'demanda')).toBe(true);

    const anon = buildTestApp({ withOwnerSession: false });
    const resAnon = await request(anon.app).get('/api/agents');
    expect(resAnon.status).toBe(401);
  });

  test('GET /api/agents/:name ejecuta el agente inyectado', async () => {
    const { app, ctx } = buildTestApp({ withOwnerSession: true });
    const payload = {
      agente: 'costo_por_plato',
      resumen: '2 platos analizados',
      hallazgos: [{ tipo: 'info', detalle: 'Margen 80%' }],
      estado: 'ok'
    };
    ctx.runAgent.mockResolvedValue(payload);

    const res = await request(app).get('/api/agents/costo_por_plato');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(payload);
    expect(ctx.runAgent).toHaveBeenCalledWith('costo_por_plato');
  });

  test('GET /api/agents/:name rechaza nombre desconocido', async () => {
    const { app, ctx } = buildTestApp({ withOwnerSession: true });
    const res = await request(app).get('/api/agents/no-existe');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('UNKNOWN_AGENT');
    expect(ctx.runAgent).not.toHaveBeenCalled();
  });
});
