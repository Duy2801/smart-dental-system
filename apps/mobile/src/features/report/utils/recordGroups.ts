/**
 * Gom hồ sơ bệnh án của bệnh nhân theo dịch vụ, mỗi dịch vụ có thể có nhiều
 * "lần điều trị" (phác đồ hoặc lần khám lẻ).
 * Bản sao logic của web (frontend-patient/src/features/dashboard/records/utils/recordGroups.ts)
 * — sửa thì sửa cả hai nơi.
 */

export type PlanEpisodeInput<P> = {
  /** ID duy nhất trong danh sách, ví dụ `plan:<id>`. */
  id: string;
  /** Tên hiển thị của dịch vụ / phác đồ (đã làm sạch). */
  label: string;
  /** Ngày dùng để sắp xếp (ISO) — null nếu chưa có. */
  sortDate: string | null;
  /** Tên dịch vụ liên quan tới phác đồ (từ lịch hẹn, hạng mục). */
  serviceAliases: string[];
  /** ID các hồ sơ khám đã gắn với bước của phác đồ. */
  linkedRecordIds: string[];
  payload: P;
};

export type VisitEpisodeInput<V> = {
  id: string;
  recordId: string;
  /** Tên dịch vụ của lần khám. */
  service: string;
  /** Tên hiển thị khi lần khám không thuộc nhóm phác đồ nào. */
  label: string;
  sortDate: string | null;
  /** Hồ sơ đã gắn trực tiếp với một bước phác đồ. */
  linkedToPlanStep: boolean;
  payload: V;
};

export type RecordEpisode<P, V> =
  | { kind: 'plan'; id: string; sortDate: string | null; payload: P }
  | { kind: 'visit'; id: string; sortDate: string | null; payload: V };

export type RecordGroup<P, V> = {
  key: string;
  label: string;
  /** Mới nhất trước, ngày null xếp cuối. */
  episodes: RecordEpisode<P, V>[];
};

export function normalizeServiceKey(value: string | null | undefined) {
  return (value ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function toTime(value: string | null) {
  if (!value) return Number.NEGATIVE_INFINITY;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

export function buildRecordGroups<P, V>(
  plans: PlanEpisodeInput<P>[],
  visits: VisitEpisodeInput<V>[],
): RecordGroup<P, V>[] {
  const groups = new Map<string, RecordGroup<P, V>>();
  const aliasToGroup = new Map<string, string>();
  const linkedRecordIds = new Set<string>();

  const ensureGroup = (key: string, label: string) => {
    let group = groups.get(key);
    if (!group) {
      group = { key, label, episodes: [] };
      groups.set(key, group);
    }
    return group;
  };

  for (const plan of plans) {
    const key = normalizeServiceKey(plan.label) || `plan:${plan.id}`;
    ensureGroup(key, plan.label).episodes.push({
      kind: 'plan',
      id: plan.id,
      sortDate: plan.sortDate,
      payload: plan.payload,
    });
    for (const alias of plan.serviceAliases) {
      const aliasKey = normalizeServiceKey(alias);
      // Phác đồ đứng trước (mới tạo hơn) giữ alias, không bị ghi đè.
      if (aliasKey && !aliasToGroup.has(aliasKey)) aliasToGroup.set(aliasKey, key);
    }
    plan.linkedRecordIds.forEach((id) => linkedRecordIds.add(id));
  }

  for (const visit of visits) {
    // Hồ sơ đã nằm trong một bước phác đồ thì đã hiển thị trong phác đồ đó.
    if (visit.linkedToPlanStep || linkedRecordIds.has(visit.recordId)) continue;

    const serviceKey = normalizeServiceKey(visit.service);
    const key =
      (serviceKey && aliasToGroup.get(serviceKey)) ||
      serviceKey ||
      normalizeServiceKey(visit.label) ||
      `visit:${visit.id}`;
    ensureGroup(key, visit.service?.trim() || visit.label).episodes.push({
      kind: 'visit',
      id: visit.id,
      sortDate: visit.sortDate,
      payload: visit.payload,
    });
  }

  const result = [...groups.values()];
  for (const group of result) {
    group.episodes.sort((a, b) => toTime(b.sortDate) - toTime(a.sortDate));
  }
  return result;
}
