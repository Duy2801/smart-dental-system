import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRecordGroups,
  normalizeServiceKey,
} from "../src/features/dashboard/records/utils/recordGroups.ts";

const plan = (id, label, sortDate, extra = {}) => ({
  id: `plan:${id}`,
  label,
  sortDate,
  serviceAliases: [],
  linkedRecordIds: [],
  payload: { id: `plan:${id}` },
  ...extra,
});

const visit = (id, service, sortDate, extra = {}) => ({
  id: `visit:${id}`,
  recordId: id,
  service,
  label: `Khám ${service}`,
  sortDate,
  linkedToPlanStep: false,
  payload: { id: `visit:${id}` },
  ...extra,
});

const ids = (group) => group.episodes.map((episode) => episode.id);

test("hai phác đồ cùng dịch vụ gom vào 1 nhóm, mới nhất trước", () => {
  const groups = buildRecordGroups(
    [
      plan("old", "Phác đồ Cấy ghép Implant đơn lẻ", "2026-03-05T00:00:00.000Z"),
      plan("new", "Phác đồ Cấy ghép Implant đơn lẻ", "2026-10-10T00:00:00.000Z"),
    ],
    [],
  );

  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, "Phác đồ Cấy ghép Implant đơn lẻ");
  assert.deepEqual(ids(groups[0]), ["plan:new", "plan:old"]);
});

test("lần khám lẻ cùng dịch vụ với phác đồ không bị ẩn, được gom vào nhóm phác đồ", () => {
  const groups = buildRecordGroups(
    [
      plan("p1", "Phác đồ Cấy ghép Implant đơn lẻ", "2026-10-10T00:00:00.000Z", {
        serviceAliases: ["Cấy ghép Implant"],
      }),
    ],
    [visit("r1", "Cấy ghép Implant", "2026-11-20T00:00:00.000Z")],
  );

  assert.equal(groups.length, 1);
  assert.deepEqual(ids(groups[0]), ["visit:r1", "plan:p1"]);
  assert.equal(groups[0].episodes[0].kind, "visit");
});

test("hồ sơ đã gắn vào bước phác đồ không bị lặp thành lần khám riêng", () => {
  const groups = buildRecordGroups(
    [
      plan("p1", "Phác đồ Bọc răng sứ", "2026-10-10T00:00:00.000Z", {
        serviceAliases: ["Bọc răng sứ"],
        linkedRecordIds: ["r-in-step"],
      }),
    ],
    [
      visit("r-in-step", "Bọc răng sứ", "2026-10-11T00:00:00.000Z"),
      visit("r-flagged", "Cạo vôi răng", "2026-10-12T00:00:00.000Z", {
        linkedToPlanStep: true,
      }),
    ],
  );

  assert.equal(groups.length, 1);
  assert.deepEqual(ids(groups[0]), ["plan:p1"]);
});

test("lần khám lẻ khác dịch vụ tạo nhóm riêng; cùng dịch vụ thì gom lại", () => {
  const groups = buildRecordGroups(
    [plan("p1", "Phác đồ Implant", "2026-10-10T00:00:00.000Z")],
    [
      visit("a", "Cạo vôi răng", "2026-01-01T00:00:00.000Z"),
      visit("b", "Trám răng", "2026-02-01T00:00:00.000Z"),
      visit("c", "cạo  vôi răng ", "2026-06-01T00:00:00.000Z"),
    ],
  );

  assert.deepEqual(
    groups.map((group) => [group.label, ids(group)]),
    [
      ["Phác đồ Implant", ["plan:p1"]],
      ["Cạo vôi răng", ["visit:c", "visit:a"]],
      ["Trám răng", ["visit:b"]],
    ],
  );
});

test("giữ thứ tự nhóm theo dữ liệu (phác đồ trước) và ngày null xếp cuối", () => {
  const groups = buildRecordGroups(
    [
      plan("x", "Phác đồ A", null),
      plan("y", "Phác đồ A", "2026-05-01T00:00:00.000Z"),
      plan("z", "Phác đồ B", "2026-01-01T00:00:00.000Z"),
    ],
    [],
  );

  assert.deepEqual(groups.map((group) => group.label), ["Phác đồ A", "Phác đồ B"]);
  assert.deepEqual(ids(groups[0]), ["plan:y", "plan:x"]);
});

test("alias của phác đồ mới hơn (đứng trước) được ưu tiên khi trùng", () => {
  const groups = buildRecordGroups(
    [
      plan("new", "Phác đồ Implant toàn hàm", "2026-10-01T00:00:00.000Z", {
        serviceAliases: ["Cấy ghép Implant"],
      }),
      plan("old", "Phác đồ Implant đơn lẻ", "2026-01-01T00:00:00.000Z", {
        serviceAliases: ["Cấy ghép Implant"],
      }),
    ],
    [visit("r", "Cấy ghép Implant", "2026-11-01T00:00:00.000Z")],
  );

  assert.equal(groups.length, 2);
  assert.deepEqual(ids(groups[0]), ["visit:r", "plan:new"]);
  assert.deepEqual(ids(groups[1]), ["plan:old"]);
});

test("không có dữ liệu thì trả về rỗng", () => {
  assert.deepEqual(buildRecordGroups([], []), []);
});

test("normalizeServiceKey bỏ khác biệt hoa thường và khoảng trắng", () => {
  assert.equal(normalizeServiceKey("  Cạo   Vôi Răng "), "cạo vôi răng");
  assert.equal(normalizeServiceKey(null), "");
  // Dạng tổ hợp (NFD) và dựng sẵn (NFC) của cùng một chữ tiếng Việt
  assert.equal(normalizeServiceKey("Cạo"), normalizeServiceKey("Cạo"));
});
