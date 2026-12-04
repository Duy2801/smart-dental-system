import type { PatientConsultationItem } from "./types";

export type ConsultationRealtimePatch = {
  id?: string;
  status?: PatientConsultationItem["status"];
  meetingUrl?: string | null;
  scheduledAt?: string;
  notes?: string | null;
  invoiceId?: string;
};

const TERMINAL_CONSULTATION_STATUSES = new Set<
  PatientConsultationItem["status"]
>(["COMPLETED", "CANCELLED", "EXPIRED", "DOCTOR_MISSED"]);

export function isTerminalConsultationStatus(
  status?: string | null,
): boolean {
  return Boolean(
    status &&
      TERMINAL_CONSULTATION_STATUSES.has(
        status as PatientConsultationItem["status"],
      ),
  );
}

/**
 * Pure helper that applies a realtime `consultation_updated` payload onto the
 * cached patient consultation list without mutating existing items.
 */
export function patchConsultationList(
  list: PatientConsultationItem[] | undefined,
  patch: ConsultationRealtimePatch,
): {
  nextList: PatientConsultationItem[] | undefined;
  previousItem: PatientConsultationItem | undefined;
  statusChanged: boolean;
  updated: boolean;
} {
  if (!Array.isArray(list) || !patch.id) {
    return {
      nextList: list,
      previousItem: undefined,
      statusChanged: false,
      updated: false,
    };
  }

  const index = list.findIndex((item) => item.id === patch.id);
  if (index === -1) {
    return {
      nextList: list,
      previousItem: undefined,
      statusChanged: false,
      updated: false,
    };
  }

  const previousItem = list[index];
  const nextStatus = patch.status ?? previousItem.status;
  const statusChanged = nextStatus !== previousItem.status;
  const nextMeetingUrl =
    patch.meetingUrl !== undefined
      ? patch.meetingUrl
      : isTerminalConsultationStatus(nextStatus)
        ? null
        : previousItem.meetingUrl;
  const nextScheduledAt = patch.scheduledAt ?? previousItem.scheduledAt;
  const nextNotes =
    patch.notes !== undefined ? patch.notes : previousItem.notes;

  const updated =
    statusChanged ||
    nextMeetingUrl !== previousItem.meetingUrl ||
    nextScheduledAt !== previousItem.scheduledAt ||
    nextNotes !== previousItem.notes;

  if (!updated) {
    return {
      nextList: list,
      previousItem,
      statusChanged: false,
      updated: false,
    };
  }

  const nextList = list.slice();
  nextList[index] = {
    ...previousItem,
    status: nextStatus,
    meetingUrl: nextMeetingUrl,
    scheduledAt: nextScheduledAt,
    notes: nextNotes,
  };

  return {
    nextList,
    previousItem,
    statusChanged,
    updated: true,
  };
}

export function hasLiveConsultation(
  list: PatientConsultationItem[] | undefined,
): boolean {
  if (!Array.isArray(list)) return false;
  return list.some(
    (item) =>
      item.status === "IN_PROGRESS" ||
      (item.status === "SCHEDULED" && item.isPaid),
  );
}
