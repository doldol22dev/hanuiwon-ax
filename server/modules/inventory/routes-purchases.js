/*
 * 이 파일이 하는 일: 구매 담당·구입 여부·실구입처를 발주 품목 줄에 연결합니다.
 * 구매 체크는 재고 변경이 아니며, 실물 입고는 발주서 입고에서만 합니다.
 */
const { all, get, run, tx } = require('../../core/db');
const { v, idParam } = require('../../core/validate');
const { badRequest, notFound, HttpError } = require('../../core/errors');
const { requireRole } = require('../../core/auth');
const { audit } = require('../../core/audit');
const time = require('../../core/time');
const stock = require('./stock');
const orders = require('./routes-orders');

const rowSchema = v.object({
  itemId: v.id({ label: '품목' }),
  qty: v.number({ min: 0, max: 1000000, label: '구매 수량' }),
  assigneeId: v.id({ optional: true, label: '담당자' }),
  vendorId: v.id({ optional: true, label: '발주 거래처' }),
  bought: v.bool(),
  boughtWhere: v.string({ max: 100, optional: true, label: '실제 구입처' }),
});
const versionSchema = v.object({ expectedVersion: v.int({ min: 1, label: '구매행 변경 번호' }) });
const SQL = `SELECT r.*,i.name AS item_name,i.unit,u.name AS assignee_name,v.name AS vendor_name,
  l.po_id,l.received_qty,po.po_no,po.status AS po_status
  FROM purchase_rows r JOIN inv_items i ON i.id=r.item_id
  LEFT JOIN users u ON u.id=r.assignee_id LEFT JOIN vendors v ON v.id=r.vendor_id
  LEFT JOIN purchase_order_items l ON l.id=r.po_line_id LEFT JOIN purchase_orders po ON po.id=l.po_id`;

function view(r) {
  return { id:r.id,itemId:r.item_id,itemName:r.item_name,unit:r.unit,qty:r.qty,assigneeId:r.assignee_id,assigneeName:r.assignee_name || null,
    vendorId:r.vendor_id,vendorName:r.vendor_name || null,bought:!!r.bought,boughtWhere:r.bought_where || '',boughtBy:r.bought_by,boughtAt:r.bought_at,
    poLineId:r.po_line_id,poId:r.po_id || null,poNo:r.po_no || null,poStatus:r.po_status || null,receivedQty:r.received_qty || 0,version:r.version,createdAt:r.created_at,updatedAt:r.updated_at };
}
function detail(id) {
  const r=get(`${SQL} WHERE r.id=?`,id);
  if (!r) throw notFound('구매 항목');
  return view(r);
}
function current(id, version) {
  const row=get('SELECT * FROM purchase_rows WHERE id=?',id);
  if (!row) throw notFound('구매 항목');
  if (row.version !== version) throw new HttpError(409,'다른 변경이 있습니다. 구매목록을 새로고침해 주세요.');
  return row;
}
function validate(d) {
  const item=stock.getItem(d.itemId);
  if (!item.active) throw badRequest('보관된 품목은 새 구매 항목으로 선택할 수 없습니다.');
  stock.quantity(d.qty);
  if (d.assigneeId && !get("SELECT id FROM users WHERE id=? AND status='active'",d.assigneeId)) throw badRequest('활성 담당자를 선택해 주세요.');
  if (d.vendorId && !get('SELECT id FROM vendors WHERE id=? AND active=1',d.vendorId)) throw badRequest('활성 발주 거래처를 선택해 주세요.');
  if (d.bought && !d.boughtWhere) throw badRequest('구매 완료를 표시하려면 실제 구입처를 적어 주세요.');
}
function createPurchase(payload, userId) {
  const d=rowSchema.parse(payload);
  return tx(() => {
    validate(d);
    const now=time.nowIso();
    const id=run(`INSERT INTO purchase_rows(item_id,qty,assignee_id,vendor_id,bought,bought_where,bought_by,bought_at,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,d.itemId,d.qty,d.assigneeId,d.vendorId,d.bought,d.bought ? d.boughtWhere : null,d.bought ? userId : null,d.bought ? now : null,now,now).lastInsertRowid;
    return detail(id);
  });
}
function updatePurchase(id,payload,userId) {
  const {expectedVersion}=versionSchema.parse(payload);
  const d=rowSchema.partial().parse(payload);
  return tx(() => {
    const old=current(id,expectedVersion);
    const next={itemId:d.itemId ?? old.item_id,qty:d.qty ?? old.qty,assigneeId:'assigneeId' in d ? d.assigneeId : old.assignee_id,
      vendorId:'vendorId' in d ? d.vendorId : old.vendor_id,bought:'bought' in d ? d.bought : !!old.bought,boughtWhere:'boughtWhere' in d ? d.boughtWhere : old.bought_where};
    if (old.po_line_id && (next.itemId !== old.item_id || next.qty !== old.qty || next.vendorId !== old.vendor_id)) throw new HttpError(409,'발주와 연결된 품목·수량·거래처는 바꿀 수 없습니다.');
    // 기존 담당·공급처의 보관은 기록 수정 자체를 막지 않습니다.
    if (next.itemId !== old.item_id || next.qty !== old.qty || next.assigneeId !== old.assignee_id || next.vendorId !== old.vendor_id) validate({...next,bought:false});
    if (next.bought && !next.boughtWhere) throw badRequest('실제 구입처를 적어 주세요.');
    if (next.itemId===old.item_id && next.qty===old.qty && next.assigneeId===old.assignee_id && next.vendorId===old.vendor_id && next.bought===!!old.bought && (next.bought ? next.boughtWhere : null)===old.bought_where) return detail(id);
    const now=time.nowIso();
    const changed=run(`UPDATE purchase_rows SET item_id=?,qty=?,assignee_id=?,vendor_id=?,bought=?,bought_where=?,bought_by=?,bought_at=?,version=version+1,updated_at=? WHERE id=? AND version=?`,
      next.itemId,next.qty,next.assigneeId,next.vendorId,next.bought,next.bought ? next.boughtWhere : null,next.bought ? old.bought_by || userId : null,next.bought ? old.bought_at || now : null,now,id,expectedVersion).changes;
    if (changed !== 1) throw new HttpError(409,'구매 항목이 바뀌었습니다.');
    return detail(id);
  });
}
function toOrders(payload,userId) {
  const d=v.object({rows:v.array(v.object({id:v.id(),expectedVersion:v.int({min:1})}),{min:1,max:200})}).parse(payload);
  return tx(() => {
    const seen=new Set(), groups=new Map();
    for (const r of d.rows) {
      if (seen.has(r.id)) throw badRequest('같은 구매 항목을 두 번 연결할 수 없습니다.');
      seen.add(r.id);
      const row=current(r.id,r.expectedVersion);
      if (row.po_line_id) throw new HttpError(409,'이미 발주에 연결된 구매 항목입니다.');
      const key=row.vendor_id || null;
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push({itemId:row.item_id,qty:row.qty,purchaseRowId:row.id});
    }
    return { orders:[...groups].map(([vendorId,items]) => orders.detail(orders.createPo({vendorId,items},userId))) };
  });
}
function linkPurchase(id,payload) {
  const d=v.object({expectedVersion:v.int({min:1}),poLineId:v.id()}).parse(payload);
  return tx(() => {
    const row=current(id,d.expectedVersion);
    const line=get('SELECT l.*,p.vendor_id,p.status FROM purchase_order_items l JOIN purchase_orders p ON p.id=l.po_id WHERE l.id=?',d.poLineId);
    if (row.po_line_id || !line || !['draft','ordered'].includes(line.status) || line.item_id!==row.item_id || line.qty!==row.qty || line.vendor_id!==row.vendor_id) throw new HttpError(409,'동일 품목·수량·공급처의 미연결 발주 줄을 선택해 주세요.');
    if (get('SELECT id FROM purchase_rows WHERE po_line_id=?',line.id)) throw new HttpError(409,'이미 구매목록에 연결된 발주 줄입니다.');
    run('UPDATE purchase_rows SET po_line_id=?,version=version+1,updated_at=? WHERE id=? AND version=?',line.id,time.nowIso(),id,d.expectedVersion);
    return detail(id);
  });
}
function register(r) {
  const manager=requireRole('manager');
  r.get('/purchases',(req,res)=>res.json({rows:all(`${SQL} ORDER BY r.id DESC`).map(view)}));
  r.post('/purchases',manager,(req,res)=>{
    const row=createPurchase(req.body,req.user.id);
    audit(req,'create','purchase_rows',row.id,'구매 항목 추가');
    res.status(201).json(row);
  });
  r.patch('/purchases/:id',manager,(req,res)=>{
    const row=updatePurchase(idParam(req.params.id),req.body,req.user.id);
    audit(req,'update','purchase_rows',row.id,'구매 항목 수정');
    res.json(row);
  });
  r.post('/purchases/to-orders',manager,(req,res)=>{
    const result=toOrders(req.body,req.user.id);
    audit(req,'create','purchase_orders',null,`구매목록 발주 연결 ${result.orders.length}건`);
    res.status(201).json(result);
  });
  r.post('/purchases/:id/link',manager,(req,res)=>{
    const row=linkPurchase(idParam(req.params.id),req.body);
    audit(req,'update','purchase_rows',row.id,'기존 발주 줄 연결');
    res.json(row);
  });
}
module.exports={register,createPurchase,updatePurchase,toOrders,linkPurchase,detail};
