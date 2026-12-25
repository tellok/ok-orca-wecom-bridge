import { accepted } from './receipt.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import lines from '../src/openers.json' with { type: 'json' };
import { draw } from '../src/openers.mjs';
import { bridge } from '../src/delivery.mjs';

function setup() {
  const map = new Map(),
    messages = [],
    logs = [],
    rows = [],
    prompts = [];
  const storage = {
    keys: () => map.keys(),
    get: (k) => structuredClone(map.get(k)),
    set(k, v) {
      // Unlike structuredClone, a JSON-only host rejects undefined object fields.
      assert.deepEqual(v, JSON.parse(JSON.stringify(v)));
      map.set(k, structuredClone(v));
    },
  };
  const make = (overrides = {}) =>
    bridge({
      bot: { id: 'b' },
      account: 'a',
      storage,
      ws: { sendMessage: async (target, m) => messages.push([target, m.markdown.content]) },
      log: (_, event) => logs.push(event),
      files: async () => [],
      ensure: async (_, r) => {
        r.id = 's';
      },
      prepare: async (_, b, t) => {
        prompts.push('test');
        return 'test';
      },
      send: async (id) => accepted(id, 'u' + (prompts.length - 1)),
      read: async () => rows,
      ...overrides,
    });
  const receive = (r, msgid, chatid = 'room') => r.receive({ msgid, chatid, chattype: 'group', from: { userid: 'a' } });
  function turn(i) {
    rows.push(
      { id: 'orca:u' + i, role: 'user', text: prompts[i], ordinal: rows.length + 1 },
      {
        kind: 'turn',
        id: 't' + i,
        opener: 'orca:u' + i,
        state: 'completed',
        outcome: 'success',
        ordinal: rows.length + 2,
      },
      { kind: 'message', role: 'assistant', id: 'm' + i, text: '回复' + i, parent: 't' + i, ordinal: rows.length + 3 },
    );
  }
  return { map, storage, make, receive, logs, turn, rows, messages };
}

test('两百句洗牌逐轮覆盖且换轮不连号重复', () => {
  assert.equal(lines.length, 200);
  assert.equal(new Set(lines.map((s) => s.replace(/[\p{P}\s]/gu, ''))).size, 200);
  let state, prior;
  for (let round = 0; round < 3; round++) {
    const seen = new Set();
    for (let i = 0; i < 200; i++) {
      const item = draw(state);
      assert.notEqual(item.line, prior);
      prior = item.line;
      seen.add(prior);
      state = item.state;
    }
    assert.deepEqual(seen, new Set(lines));
  }
});

test('三秒即时提示按群独立轮换，重启不重复，重复输入不消费', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100 });
  const h = setup();
  let r = h.make();
  await h.receive(r, 'one');
  await h.receive(r, 'one');
  t.mock.timers.tick(3000);
  await new Promise((resolve) => setImmediate(resolve));
  r = h.make();
  await r.restore();
  await h.receive(r, 'two');
  await h.receive(r, 'three', 'other');
  t.mock.timers.tick(3000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    h.messages.map((x) => x[0]),
    ['room', 'room', 'other'],
  );
  assert.ok(h.messages.every((x) => lines.includes(x[1])));
  assert.notEqual(h.messages[0][1], h.messages[1][1]);
  assert.deepEqual(
    [...h.map.values()].filter((x) => x.left).map((x) => x.left.length),
    [198, 199],
  );
});

test('严格存储接受非委派首发，快速完成不提示且不吞同群其他请求的提示', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100 });
  const h = setup(),
    r = h.make();
  await h.receive(r, 'one');
  await h.receive(r, 'two');
  h.turn(0);
  await r.poll();
  t.mock.timers.tick(3000);
  assert.equal(h.messages.length, 2);
  assert.equal(h.messages[0][1], '回复0');
  assert.ok(lines.includes(h.messages[1][1]));
  assert.ok(!h.logs.includes('storage.room_failed'));
});

test('入箱拒绝时不先发送，重启按原序恢复无独立结论的积压文字', async () => {
  const h = setup();
  const r = h.make({
    storage: {
      ...h.storage,
      set(k, v) {
        if (v.outbox?.length) throw Error('private');
        h.storage.set(k, v);
      },
    },
  });
  await h.receive(r, 'one');
  h.turn(0);
  h.rows[1].outcome = null;
  h.rows.push(
    { kind: 'tool-call', parent: 't0', ordinal: 4 },
    { kind: 'message', role: 'assistant', parent: 't0', id: 'end', text: '后文', ordinal: 5 },
  );
  await r.poll();
  assert.deepEqual(h.messages, []);
  assert.ok(h.logs.includes('storage.room_failed'));
  const next = h.make();
  await next.restore();
  await next.poll();
  await next.poll();
  assert.deepEqual(
    h.messages.map((x) => x[1].split('\n').at(-1)),
    ['回复0', '后文'],
  );
  assert.deepEqual(next.status(), []);
});
