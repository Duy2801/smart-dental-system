"use client";

import { useMemo, useState } from "react";
import {
  cleanRecordTitle,
  detectTreatmentCategory,
  formatShortDate,
  type TreatmentRecordView,
} from "./recordMappers";
import { RecordTreatmentCard } from "./RecordTreatmentCard";
import { RecordMedicalVisitCard } from "./RecordMedicalVisitCard";
import { RecordPatientHeader } from "./RecordPatientHeader";
import { DashboardIcon } from "../../common/DashboardIcon";
import type { PatientProfile } from "../../appointment/api";
import type { PatientRecordsResponse, TreatmentPlanRecord } from "../api";
import { buildRecordGroups, type RecordGroup } from "../utils/recordGroups";

type RecordHistorySectionProps = {
  treatments: TreatmentRecordView[];
  recordsData: PatientRecordsResponse | null;
  profiles?: PatientProfile[];
  selectedPatientId?: string;
  onSelectPatient?: (patientId: string) => void;
  profilesLoading?: boolean;
  summaryLoading?: boolean;
  plansLoading?: boolean;
  summaryError?: boolean;
  plansError?: boolean;
};

const relationshipLabels: Record<string, string> = {
  SELF: "Tôi",
  CHILD: "Con",
  FATHER: "Bố",
  MOTHER: "Mẹ",
  OTHER: "Người thân",
};

type BadgeTone = "blue" | "green" | "slate" | "rose" | "amber";

const planStatusBadges: Record<string, { label: string; tone: BadgeTone }> = {
  PLANNED: { label: "Đã lên kế hoạch", tone: "slate" },
  IN_PROGRESS: { label: "Đang điều trị", tone: "blue" },
  COMPLETED: { label: "Hoàn thành", tone: "green" },
  CANCELLED: { label: "Đã hủy", tone: "rose" },
};

const badgeToneClasses: Record<BadgeTone, string> = {
  blue: "bg-blue-50 text-[#0058bc] border-blue-200/70",
  green: "bg-emerald-50 text-emerald-700 border-emerald-200/70",
  slate: "bg-slate-100 text-slate-600 border-slate-200",
  rose: "bg-rose-50 text-rose-700 border-rose-200/70",
  amber: "bg-amber-50 text-amber-700 border-amber-200/70",
};

type MedicalVisitRecord = PatientRecordsResponse["medicalRecords"][number];

type EpisodeDisplay = {
  title: string;
  date: string;
  doctor: string;
  category: string;
  /** Nhãn ngắn hiển thị dạng badge. */
  statusLabel: string;
  statusTone: BadgeTone;
  /** Dòng mô tả phụ (chẩn đoán), có thể dài nên sẽ bị cắt gọn. */
  summary: string | null;
};

type UnifiedRecordItem =
  | ({ type: "plan"; id: string; treatment: TreatmentRecordView } & EpisodeDisplay)
  | ({ type: "visit"; id: string; record: MedicalVisitRecord } & EpisodeDisplay);

type RecordGroupView = RecordGroup<UnifiedRecordItem, UnifiedRecordItem>;

/** Ngày đại diện cho phác đồ: ngày bắt đầu, nếu chưa có thì ngày sớm nhất của các bước. */
function getPlanSortDate(plan: TreatmentPlanRecord | undefined) {
  if (!plan) return null;
  if (plan.startDate) return plan.startDate;
  const stepDates = plan.steps
    .flatMap((step) => [
      step.completedAt,
      step.expectedDate,
      ...step.appointments.map((appointment) => appointment.scheduledAt),
    ])
    .filter((value): value is string => Boolean(value))
    .sort();
  return stepDates[0] ?? null;
}

function episodeOf(group: RecordGroupView, episodeId: string) {
  return group.episodes.find((episode) => episode.id === episodeId)?.payload;
}

export function RecordHistorySection({
  treatments,
  recordsData,
  profiles = [],
  selectedPatientId,
  onSelectPatient,
  profilesLoading = false,
  summaryLoading = false,
  plansLoading = false,
  summaryError = false,
  plansError = false,
}: RecordHistorySectionProps) {
  const [selectedGroupKey, setSelectedGroupKey] = useState("");
  const [selectedEpisodeId, setSelectedEpisodeId] = useState("");
  const medicalRecords = recordsData?.medicalRecords;
  const rawPlans = recordsData?.treatmentPlans;

  // Gom hồ sơ theo dịch vụ: mỗi dịch vụ 1 mục, bên trong là các lần điều trị (phác đồ / lần khám lẻ)
  const recordGroups: RecordGroupView[] = useMemo(() => {
    const planById = new Map((rawPlans ?? []).map((plan) => [plan.id, plan]));

    const planInputs = treatments.map((t) => {
      const raw = planById.get(t.id);
      const title = cleanRecordTitle(t.title, t.category);
      const badge = (raw && planStatusBadges[raw.status]) || { label: "Phác đồ", tone: "blue" as const };
      const item: UnifiedRecordItem = {
        type: "plan",
        id: `plan:${t.id}`,
        treatment: t,
        title,
        date: t.date,
        doctor: t.doctor,
        category: t.category || detectTreatmentCategory(t.title),
        statusLabel: badge.label,
        statusTone: badge.tone,
        summary: t.tooth && t.tooth !== "Theo chỉ định" ? `Răng ${t.tooth}` : null,
      };
      const serviceAliases = [
        ...(raw?.steps ?? []).flatMap((step) => step.appointments.map((appointment) => appointment.service)),
        ...(Array.isArray(raw?.items)
          ? raw.items.map((entry) => (entry?.service ? String(entry.service) : ""))
          : []),
      ].filter(Boolean);
      const linkedRecordIds = [
        ...(raw?.steps ?? []).flatMap((step) => step.medicalRecords.map((record) => record.id)),
        ...t.treatmentPlan.map((step) => step.medicalRecordId).filter((id): id is string => Boolean(id)),
      ];
      return {
        id: item.id,
        label: title,
        sortDate: getPlanSortDate(raw),
        serviceAliases,
        linkedRecordIds,
        payload: item,
      };
    });

    const visitInputs = (medicalRecords ?? []).map((r) => {
      const title = cleanRecordTitle(r.diagnosis || r.service, r.service);
      const item: UnifiedRecordItem = {
        type: "visit",
        id: `visit:${r.id}`,
        record: r,
        title,
        date: formatShortDate(r.createdAt),
        doctor: r.doctor || "Bác sĩ phụ trách",
        category: r.service || detectTreatmentCategory(r.diagnosis || ""),
        statusLabel: "Khám lẻ",
        statusTone: "amber",
        summary: r.diagnosis?.trim() || r.chiefComplaint?.trim() || null,
      };
      return {
        id: item.id,
        recordId: r.id,
        service: r.service,
        label: title,
        sortDate: r.createdAt,
        linkedToPlanStep: Boolean(r.treatmentPlanStepId),
        payload: item,
      };
    });

    return buildRecordGroups(planInputs, visitInputs);
  }, [treatments, medicalRecords, rawPlans]);

  const activeGroup =
    recordGroups.find((group) => group.key === selectedGroupKey) ?? recordGroups[0] ?? null;
  const activeRecord = activeGroup
    ? (episodeOf(activeGroup, selectedEpisodeId) ?? activeGroup.episodes[0]?.payload ?? null)
    : null;

  return (
    <div className="space-y-8 animate-in fade-in duration-300">
      {/* Left-Aligned Hero Section */}
      <section className="py-2 space-y-3 text-left">
        <div>
        </div>
        <h1 className="text-2xl sm:text-3xl font-black text-[#07366f]">
          Hồ Sơ Bệnh Án & Lịch Sử Điều Trị
        </h1>

        <p className="text-sm text-slate-600 leading-relaxed max-w-3xl">
          Chọn người khám trong gia đình và xem chi tiết hồ sơ bệnh án, đơn thuốc và tiến trình điều trị y khoa.
        </p>
      </section>

      {/* Main Consolidated Dashboard Panel */}
      <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-0 lg:grid-cols-[340px_minmax(0,1fr)]">
          <div className="border-b border-slate-200 bg-[#f4f9fd]/70 p-4 sm:p-5 lg:border-b-0 lg:border-r space-y-4">
            {/* Section 1: Family Profile Picker */}
            {profiles.length > 0 && (
              <div className="space-y-2.5">
                <label htmlFor="record-patient-profile" className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <DashboardIcon name="user" className="h-3.5 w-3.5 text-[#0058bc]" />
                  Hồ Sơ Người Khám ({profiles.length}):
                </label>

                <div className="relative">
                  <select
                    id="record-patient-profile"
                    value={selectedPatientId ?? (profiles.find((profile) => profile.isPrimary) ?? profiles[0]).id}
                    onChange={(event) => onSelectPatient?.(event.target.value)}
                    className="w-full appearance-none rounded-xl border border-slate-200/90 bg-white pl-3.5 pr-10 py-2.5 text-sm font-semibold text-slate-800 shadow-xs outline-none transition hover:border-blue-300 focus:border-[#0058bc] focus:ring-2 focus:ring-blue-100 cursor-pointer"
                  >
                    {profiles.map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.fullName} — {relationshipLabels[profile.relationship] ?? "Người thân"}{profile.isPrimary ? " (Hồ sơ chính)" : ""}
                      </option>
                    ))}
                  </select>
                  <div className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400">
                    <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                    </svg>
                  </div>
                </div>
              </div>
            )}
            {profilesLoading && <p className="text-xs text-slate-500">Đang tải danh sách người khám...</p>}

            {/* Section 2: Medical Record Picker (Selectbox) */}
            <div className={`space-y-2.5 ${profiles.length > 0 ? "pt-2 border-t border-slate-200/80" : ""}`}>
              <div className="flex items-center justify-between px-0.5">
                <label htmlFor="record-medical-plan" className="text-xs font-black uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <DashboardIcon name="document" className="h-3.5 w-3.5 text-[#0058bc]" />
                  Hồ Sơ Bệnh Án ({recordGroups.length}):
                </label>
                {recordGroups.length > 0 && (
                  <span className="text-[10px] font-bold text-[#0058bc] bg-blue-50 px-2.5 py-0.5 rounded-full border border-blue-200/60">
                    {recordGroups.length} dịch vụ điều trị
                  </span>
                )}
              </div>

              {(plansLoading || profilesLoading || summaryLoading) && !recordGroups.length ? (
                <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-500 animate-pulse">
                  Đang tải hồ sơ bệnh án...
                </div>
              ) : (plansError && summaryError) ? (
                <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                  Không tải được hồ sơ bệnh án. Vui lòng thử lại sau.
                </p>
              ) : recordGroups.length ? (
                <div className="space-y-4">
                  <div className="relative">
                    <select
                      id="record-medical-plan"
                      value={activeGroup?.key ?? ""}
                      onChange={(event) => {
                        setSelectedGroupKey(event.target.value);
                        setSelectedEpisodeId("");
                      }}
                      className="w-full appearance-none rounded-xl border border-slate-200/90 bg-white pl-3.5 pr-10 py-2.5 text-sm font-semibold text-slate-800 shadow-xs outline-none transition hover:border-blue-300 focus:border-[#0058bc] focus:ring-2 focus:ring-blue-100 cursor-pointer"
                    >
                      {recordGroups.map((group) => (
                        <option key={group.key} value={group.key}>
                          {group.label}
                          {group.episodes.length > 1 ? ` (${group.episodes.length} lần)` : ""}
                        </option>
                      ))}
                    </select>
                    <div className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400">
                      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                      </svg>
                    </div>
                  </div>

                  {activeGroup && activeGroup.episodes.length > 1 && (
                    <div className="space-y-2.5">
                      <p id="record-episode-label" className="text-xs font-black uppercase tracking-wider text-slate-500 flex items-center gap-1.5 px-0.5">
                        <DashboardIcon name="calendar" className="h-3.5 w-3.5 text-[#0058bc]" />
                        Lần Điều Trị ({activeGroup.episodes.length}):
                      </p>
                      <div
                        role="radiogroup"
                        aria-labelledby="record-episode-label"
                        className="space-y-2 max-h-[360px] overflow-y-auto pr-0.5"
                      >
                        {activeGroup.episodes.map((episode, index) => {
                          const item = episode.payload;
                          const selected = item.id === activeRecord?.id;
                          return (
                            <button
                              key={episode.id}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              onClick={() => setSelectedEpisodeId(episode.id)}
                              className={`w-full rounded-xl border px-3.5 py-3 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-200 cursor-pointer ${
                                selected
                                  ? "border-[#0058bc] bg-blue-50/70 shadow-sm"
                                  : "border-slate-200/90 bg-white hover:border-blue-300"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className={`text-sm font-black ${selected ? "text-[#07366f]" : "text-slate-800"}`}>
                                  {episode.sortDate ? formatShortDate(episode.sortDate) : "Chưa có ngày"}
                                </span>
                                <div className="flex shrink-0 items-center gap-1.5">
                                  {index === 0 && (
                                    <span className="text-[10px] font-bold text-slate-400">Mới nhất</span>
                                  )}
                                  <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${badgeToneClasses[item.statusTone]}`}>
                                    {item.statusLabel}
                                  </span>
                                </div>
                              </div>
                              {item.summary && (
                                <p className="mt-1 line-clamp-2 text-xs text-slate-600" title={item.summary}>
                                  {item.summary}
                                </p>
                              )}
                              <p className="mt-1 truncate text-[11px] font-medium text-slate-400" title={item.doctor}>
                                {item.doctor}
                              </p>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center space-y-2">
                  <DashboardIcon name="document" className="mx-auto h-7 w-7 text-slate-300" />
                  <p className="text-xs font-bold text-slate-600">
                    Chưa có hồ sơ bệnh án
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Bác sĩ chưa tạo hồ sơ bệnh án hoặc kế hoạch điều trị cho người khám này.
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Detailed Record View */}
          <div className="space-y-5 p-4 sm:p-6 lg:p-7 bg-[#f4f9fd]/40">
            {(summaryLoading || profilesLoading || plansLoading) && !recordsData && (
              <p className="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-500 animate-pulse">
                Đang tải hồ sơ bệnh nhân...
              </p>
            )}
            {summaryError && plansError && (
              <p role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-700">
                Không tải được thông tin bệnh án. Vui lòng thử lại sau.
              </p>
            )}
            {recordsData?.patient && (
              <RecordPatientHeader
                patient={recordsData.patient}
                doctor={activeRecord?.doctor}
                specialty={activeRecord?.type === "plan" ? activeRecord.treatment.specialty : undefined}
                recordDate={activeRecord?.date}
              />
            )}
            {activeRecord?.type === "visit" ? (
              <RecordMedicalVisitCard key={activeRecord.record.id} record={activeRecord.record} />
            ) : activeRecord?.type === "plan" && recordsData ? (
              <RecordTreatmentCard
                key={activeRecord.treatment.id}
                treatment={activeRecord.treatment}
                index={treatments.findIndex(
                  (item) => item.id === activeRecord.treatment.id,
                )}
                recordsData={recordsData}
              />
            ) : (
              <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-12 text-center space-y-3 shadow-xs">
                <DashboardIcon name="document" className="mx-auto h-12 w-12 text-slate-300" />
                <h3 className="text-base font-bold text-slate-800">
                  Chưa chọn hồ sơ bệnh án
                </h3>
                <p className="text-xs text-slate-500 max-w-sm mx-auto">
                  {plansLoading ? "Hồ sơ sẽ xuất hiện khi tải xong." : "Bác sĩ chưa lập hồ sơ bệnh án cho người khám này."}
                </p>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
