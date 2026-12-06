/*
 * 이 파일이 하는 일: 선택 입고 희망일의 저장·삭제·기존 값 보존과 날짜 지정 발주만 지연 알림에 포함되는지 시험합니다.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers');
const time = require('../server/core/time');

let server;
let itemId;
before(async () => {
  server = await startServer({ demo: true });
  itemId = (await server.admin.get('/api/inventory/items')).data.rows[0].id;
});
after(async () => server && server.close());

async function create(body = {}) {
  const response = await server.admin.post('/api/inventory/orders', {
    items: [{ itemId, qty: 1 }], ...body,
  });
  assert.equal(response.status, 201);
  return response.data;
}

test('희망일 생략·빈 문자열·null 발주와 자동 발주는 날짜 없이 저장된다', async () => {
  for (const body of [{}, { expectedDate: '' }, { expectedDate: null }]) {
    const po = await create(body);
    assert.equal(po.expectedDate, null);
    assert.equal(po.overdue, false);
    assert.equal(po.daysToExpected, null);
  }
  const response = await server.admin.post('/api/inventory/orders/auto', {
    groups: [{ vendorId: null, expectedDate: null, items: [{ itemId, qty: 2 }] }],
  });
  assert.equal(response.status, 201);
  assert.equal(response.data.created[0].expectedDate, null);
});

test('기존 희망일은 생략하면 보존하고 발주할 때 명시적으로 비우면 삭제한다', async () => {
  const date = time.addDays(time.today(), 15);
  const preserved = await create({ expectedDate: date });
  const ordered = await server.admin.post(`/api/inventory/orders/${preserved.id}/order`);
  assert.equal(ordered.status, 200);
  assert.equal(ordered.data.expectedDate, date, '기존 발주서와 API 호출은 날짜 생략 시 보존');
  for (const value of [null, '']) {
    const po = await create({ expectedDate: date });
    const response = await server.admin.post(`/api/inventory/orders/${po.id}/order`, { expectedDate: value });
    assert.equal(response.status, 200);
    assert.equal(response.data.expectedDate, null, '지운 날짜를 기존 날짜로 복원하지 않음');
    assert.equal(response.data.overdue, false);
  }
});

test('명시된 지난 날짜만 지연 알림, 미래 날짜만 입고 예정에 포함된다', async () => {
  const undated = await create();
  const past = await create({ expectedDate: time.addDays(time.today(), -1) });
  const future = await create({ expectedDate: time.addDays(time.today(), 3) });
  for (const po of [undated, past, future]) {
    assert.equal((await server.admin.post(`/api/inventory/orders/${po.id}/order`)).status, 200);
  }
  const list = (await server.admin.get('/api/inventory/orders')).data.rows;
  assert.equal(list.find((po) => po.id === undated.id).overdue, false);
  assert.equal(list.find((po) => po.id === past.id).overdue, true);
  assert.equal(list.find((po) => po.id === future.id).overdue, false);
  let dashboard = (await server.admin.get('/api/dashboard')).data;
  assert.equal(dashboard.todos.some((todo) => todo.id === `inv-po-late-${past.id}`), true);
  assert.equal(dashboard.upcoming.some((todo) => todo.id === `inv-po-due-${future.id}`), true);
  assert.equal([...dashboard.todos, ...dashboard.upcoming].some((todo) =>
    todo.id === `inv-po-late-${undated.id}` || todo.id === `inv-po-due-${undated.id}`), false);
  for (const po of [past, future]) {
    const response = await server.admin.patch(`/api/inventory/orders/${po.id}`, { expectedDate: null });
    assert.equal(response.status, 200);
    assert.equal(response.data.expectedDate, null);
  }
  dashboard = (await server.admin.get('/api/dashboard')).data;
  assert.equal(dashboard.todos.some((todo) => todo.id === `inv-po-late-${past.id}`), false);
  assert.equal(dashboard.upcoming.some((todo) => todo.id === `inv-po-due-${future.id}`), false);
});

test('메모만 수정하면 저장된 희망일과 품목이 보존되고 잘못된 날짜는 거절한다', async () => {
  const date = time.addDays(time.today(), 7);
  const po = await create({ expectedDate: date });
  const updated = await server.admin.patch(`/api/inventory/orders/${po.id}`, { note: '문 앞 배송' });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.expectedDate, date);
  assert.deepEqual(updated.data.lines, po.lines);
  const invalid = await server.admin.patch(`/api/inventory/orders/${po.id}`, { expectedDate: '2026-02-30' });
  assert.equal(invalid.status, 400);
  const readback = await server.admin.get(`/api/inventory/orders/${po.id}`);
  assert.equal(readback.data.expectedDate, date);
  assert.equal(readback.data.note, '문 앞 배송');
});
