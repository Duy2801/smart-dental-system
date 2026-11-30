import {
  buildRecordGroups,
  normalizeServiceKey,
  type PlanEpisodeInput,
  type RecordGroup,
  type VisitEpisodeInput,
} from '../src/features/report/utils/recordGroups';

type Payload = { id: string };

const plan = (
  id: string,
  label: string,
  sortDate: string | null,
  extra: Partial<PlanEpisodeInput<Payload>> = {},
): PlanEpisodeInput<Payload> => ({
  id: `plan:${id}`,
  label,
  sortDate,
  serviceAliases: [],
  linkedRecordIds: [],
  payload: { id: `plan:${id}` },
  ...extra,
});

const visit = (
  id: string,
  service: string,
  sortDate: string | null,
  extra: Partial<VisitEpisodeInput<Payload>> = {},
): VisitEpisodeInput<Payload> => ({
  id: `visit:${id}`,
  recordId: id,
  service,
  label: `Khám ${service}`,
  sortDate,
  linkedToPlanStep: false,
  payload: { id: `visit:${id}` },
  ...extra,
});

const ids = (group: RecordGroup<Payload, unknown>) => group.episodes.map(episode => episode.id);

describe('buildRecordGroups', () => {
  it('gom 2 phác đồ cùng dịch vụ vào 1 nhóm, mới nhất trước', () => {
    const groups = buildRecordGroups(
      [
        plan('old', 'Phác đồ Cấy ghép Implant đơn lẻ', '2026-03-05T00:00:00.000Z'),
        plan('new', 'Phác đồ Cấy ghép Implant đơn lẻ', '2026-10-10T00:00:00.000Z'),
      ],
      [],
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe('Phác đồ Cấy ghép Implant đơn lẻ');
    expect(ids(groups[0])).toEqual(['plan:new', 'plan:old']);
  });

  it('lần khám lẻ cùng dịch vụ với phác đồ không bị ẩn, được gom vào nhóm phác đồ', () => {
    const groups = buildRecordGroups(
      [
        plan('p1', 'Phác đồ Cấy ghép Implant đơn lẻ', '2026-10-10T00:00:00.000Z', {
          serviceAliases: ['Cấy ghép Implant'],
        }),
      ],
      [visit('r1', 'Cấy ghép Implant', '2026-11-20T00:00:00.000Z')],
    );
    expect(groups).toHaveLength(1);
    expect(ids(groups[0])).toEqual(['visit:r1', 'plan:p1']);
    expect(groups[0].episodes[0].kind).toBe('visit');
  });

  it('hồ sơ đã gắn vào bước phác đồ không bị lặp thành lần khám riêng', () => {
    const groups = buildRecordGroups(
      [
        plan('p1', 'Phác đồ Bọc răng sứ', '2026-10-10T00:00:00.000Z', {
          serviceAliases: ['Bọc răng sứ'],
          linkedRecordIds: ['r-in-step'],
        }),
      ],
      [
        visit('r-in-step', 'Bọc răng sứ', '2026-10-11T00:00:00.000Z'),
        visit('r-flagged', 'Cạo vôi răng', '2026-10-12T00:00:00.000Z', {
          linkedToPlanStep: true,
        }),
      ],
    );
    expect(groups).toHaveLength(1);
    expect(ids(groups[0])).toEqual(['plan:p1']);
  });

  it('lần khám lẻ khác dịch vụ tạo nhóm riêng; cùng dịch vụ thì gom lại', () => {
    const groups = buildRecordGroups(
      [plan('p1', 'Phác đồ Implant', '2026-10-10T00:00:00.000Z')],
      [
        visit('a', 'Cạo vôi răng', '2026-01-01T00:00:00.000Z'),
        visit('b', 'Trám răng', '2026-02-01T00:00:00.000Z'),
        visit('c', 'cạo  vôi răng ', '2026-06-01T00:00:00.000Z'),
      ],
    );
    expect(groups.map(group => [group.label, ids(group)])).toEqual([
      ['Phác đồ Implant', ['plan:p1']],
      ['Cạo vôi răng', ['visit:c', 'visit:a']],
      ['Trám răng', ['visit:b']],
    ]);
  });

  it('giữ thứ tự nhóm theo dữ liệu và ngày null xếp cuối', () => {
    const groups = buildRecordGroups(
      [
        plan('x', 'Phác đồ A', null),
        plan('y', 'Phác đồ A', '2026-05-01T00:00:00.000Z'),
        plan('z', 'Phác đồ B', '2026-01-01T00:00:00.000Z'),
      ],
      [],
    );
    expect(groups.map(group => group.label)).toEqual(['Phác đồ A', 'Phác đồ B']);
    expect(ids(groups[0])).toEqual(['plan:y', 'plan:x']);
  });

  it('alias của phác đồ mới hơn (đứng trước) được ưu tiên khi trùng', () => {
    const groups = buildRecordGroups(
      [
        plan('new', 'Phác đồ Implant toàn hàm', '2026-10-01T00:00:00.000Z', {
          serviceAliases: ['Cấy ghép Implant'],
        }),
        plan('old', 'Phác đồ Implant đơn lẻ', '2026-01-01T00:00:00.000Z', {
          serviceAliases: ['Cấy ghép Implant'],
        }),
      ],
      [visit('r', 'Cấy ghép Implant', '2026-11-01T00:00:00.000Z')],
    );
    expect(groups).toHaveLength(2);
    expect(ids(groups[0])).toEqual(['visit:r', 'plan:new']);
    expect(ids(groups[1])).toEqual(['plan:old']);
  });

  it('không có dữ liệu thì trả về rỗng', () => {
    expect(buildRecordGroups([], [])).toEqual([]);
  });
});

describe('normalizeServiceKey', () => {
  it('bỏ khác biệt hoa thường, khoảng trắng và dạng Unicode', () => {
    expect(normalizeServiceKey('  Cạo   Vôi Răng ')).toBe('cạo vôi răng');
    expect(normalizeServiceKey(null)).toBe('');
    expect(normalizeServiceKey('Cạo')).toBe(normalizeServiceKey('Cạo'));
  });
});
