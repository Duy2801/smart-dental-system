import assert from "node:assert/strict";
import test from "node:test";
import {
  hasLiveConsultation,
  patchConsultationList,
} from "../src/features/dashboard/consultation/realtimeSync.ts";

const makeItem = (overrides = {}) => ({
  id: "consult-1",
  patientId: "patient-1",
  patientName: "Nguyen Van A",
  patientCode: "BN-001",
  scheduledAt: "2026-12-04T16:15:00.000Z",
  durationMinutes: 15,
  status: "IN_PROGRESS",
  meetingUrl: "https://meet.darmstadt.social/sds-consult-1",
  fee: 50000,
  isPaid: true,
  notes: "Đau răng",
  createdAt: "2026-12-04T15:00:00.000Z",
  doctorName: "BS. Huỳnh Mai Chi",
  ...overrides,
});

test("chuyển trạng thái sang COMPLETED và xoá meetingUrl ngay lập tức", () => {
  const list = [makeItem()];
  const result = patchConsultationList(list, {
    id: "consult-1",
    status: "COMPLETED",
  });

  assert.equal(result.updated, true);
  assert.equal(result.statusChanged, true);
  assert.equal(result.previousItem?.status, "IN_PROGRESS");
  assert.equal(result.nextList?.[0].status, "COMPLETED");
  assert.equal(result.nextList?.[0].meetingUrl, null);
  // Không mutate danh sách gốc
  assert.equal(list[0].status, "IN_PROGRESS");
});

test("sự kiện trùng trạng thái COMPLETED không báo statusChanged lần hai", () => {
  const list = [makeItem({ status: "COMPLETED", meetingUrl: null })];
  const result = patchConsultationList(list, {
    id: "consult-1",
    status: "COMPLETED",
    meetingUrl: null,
  });

  assert.equal(result.updated, false);
  assert.equal(result.statusChanged, false);
  assert.equal(result.nextList, list);
});

test("cập nhật meetingUrl khi sự kiện IN_PROGRESS thứ hai gửi kèm link phòng", () => {
  const list = [makeItem({ status: "IN_PROGRESS", meetingUrl: null })];
  const result = patchConsultationList(list, {
    id: "consult-1",
    status: "IN_PROGRESS",
    meetingUrl: "https://meet.darmstadt.social/sds-consult-1",
  });

  assert.equal(result.updated, true);
  assert.equal(result.statusChanged, false);
  assert.equal(
    result.nextList?.[0].meetingUrl,
    "https://meet.darmstadt.social/sds-consult-1",
  );
});

test("hasLiveConsultation chỉ bật fallback polling khi còn ca đang diễn ra hoặc đã thanh toán chờ khám", () => {
  assert.equal(hasLiveConsultation([makeItem({ status: "IN_PROGRESS" })]), true);
  assert.equal(
    hasLiveConsultation([makeItem({ status: "SCHEDULED", isPaid: true })]),
    true,
  );
  assert.equal(
    hasLiveConsultation([makeItem({ status: "COMPLETED", isPaid: true })]),
    false,
  );
  assert.equal(
    hasLiveConsultation([
      makeItem({ status: "PENDING_PAYMENT", isPaid: false }),
    ]),
    false,
  );
});
