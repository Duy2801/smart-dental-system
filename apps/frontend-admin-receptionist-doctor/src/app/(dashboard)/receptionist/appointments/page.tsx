"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { cn } from "@/src/lib/utils/cn";
import { Header } from "@/src/components/layout/header";
import { AppointmentStatusBadge } from "@/src/components/shared/appointment-status-badge";
import type { AppointmentStatus } from "@/src/components/shared/appointment-status-badge";
import apiClient from "@/src/lib/api/client";
import {
  canCheckInAppointment,
  mapAppointments,
  localDateStr,
} from "@/src/lib/receptionist/mappers";
import type {
  ApiAppointment,
  ReceptionistAppointment,
} from "@/src/lib/receptionist/mappers";
import { getApiErrorMessage } from "@/src/lib/utils/api-error";
import { formatDoctorName } from "@/src/lib/utils/format";
import { useAppDialog } from "@/src/providers/app-dialog-provider";
import {
  CalendarPlus,
  MagnifyingGlass,
  Funnel,
  CalendarBlank,
  Phone,
  UserCheck,
  UserCircleCheck,
  BellSimpleRinging,
  Receipt,
  DotsThree,
  Eye,
  CalendarDots,
  X,
  Warning,
  CaretLeft,
  CaretRight,
  Stethoscope,
  UserMinus,
  ArrowClockwise,
  CircleNotch,
} from "@phosphor-icons/react";

type Appointment = ReceptionistAppointment;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getInitials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .map((w) => w[0])
    .slice(-2)
    .join("")
    .toUpperCase();
}

const AVATAR_COLORS = [
  "bg-brand-light text-brand-dark",
  "bg-amber-100 text-amber-800",
  "bg-emerald-100 text-emerald-800",
  "bg-violet-100 text-violet-800",
];

function getAvatarColor(name: string): string {
  let hash = 0;
  for (const c of name)
    hash = (hash * 31 + c.charCodeAt(0)) % AVATAR_COLORS.length;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function formatTime(t?: string): string {
  if (!t) return "--:--";
  return t.slice(0, 5);
}

function shiftDate(dateId: string, days: number): string {
  const date = new Date(`${dateId}T12:00:00+07:00`);
  date.setUTCDate(date.getUTCDate() + days);
  return localDateStr(date);
}

function formatDateLabel(dateId: string): string {
  const today = localDateStr();
  // Tự format thay vì toLocaleDateString: ICU của Node ("Th 2") và trình duyệt
  // ("Thứ 2") khác nhau nên gây lỗi hydration.
  const [, month, day] = dateId.split("-");
  const weekday = new Date(`${dateId}T12:00:00+07:00`).getUTCDay();
  const label = `${weekday === 0 ? "CN" : `Thứ ${weekday + 1}`}, ${day}/${month}`;
  if (dateId === today) return `Hôm nay — ${label}`;
  if (dateId === shiftDate(today, -1)) return `Hôm qua — ${label}`;
  if (dateId === shiftDate(today, 1)) return `Ngày mai — ${label}`;
  return label;
}

function getTiming(apt: Appointment, now: number) {
  const scheduledAt = new Date(apt.scheduledAt ?? "").getTime();
  const appointmentDate = Number.isNaN(scheduledAt)
    ? ""
    : localDateStr(new Date(scheduledAt));
  const today = localDateStr(new Date(now));
  return {
    canConfirm: appointmentDate >= today,
    canCheckIn: canCheckInAppointment(apt.scheduledAt, now),
    canMarkNoShow: scheduledAt <= now,
    canRemind: scheduledAt > now,
  };
}

// ---------------------------------------------------------------------------
// Skeletons
// ---------------------------------------------------------------------------

function TableRowSkeleton() {
  return (
    <tr>
      {[120, 160, 140, 100, 90, 80].map((w, i) => (
        <td key={i} className="px-5 py-4">
          <div
            className="h-4 rounded animate-pulse bg-slate-200"
            style={{ width: w }}
          />
        </td>
      ))}
    </tr>
  );
}

function statusEndpoint(status: AppointmentStatus): string | null {
  if (status === "CONFIRMED") return "confirm";
  if (status === "CHECKED_IN") return "check-in";
  if (status === "IN_PROGRESS") return "start";
  if (status === "CANCELLED") return "cancel";
  if (status === "NO_SHOW") return "no-show";
  return null;
}

// ---------------------------------------------------------------------------
// Dropdown menu (click-based, accessible)
// ---------------------------------------------------------------------------

function ActionMenu({
  apt,
  onStatusChange,
  onSendReminder,
  now,
  disabled,
}: {
  apt: Appointment;
  onStatusChange: (id: string, status: AppointmentStatus) => void;
  onSendReminder?: (id: string, patientName: string) => void;
  now: number;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({
    left: 0,
    top: 0,
    opensUpward: false,
  });

  const toggleMenu = () => {
    if (open) {
      setOpen(false);
      return;
    }

    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;

    const menuWidth = 224;
    const menuHeight = 220;
    const gap = 4;
    const viewportPadding = 8;
    const hasRoomBelow = rect.bottom + gap + menuHeight <= window.innerHeight;

    setPosition({
      left: Math.max(
        viewportPadding,
        Math.min(
          rect.right - menuWidth,
          window.innerWidth - menuWidth - viewportPadding,
        ),
      ),
      top: hasRoomBelow ? rect.bottom + gap : rect.top - gap,
      opensUpward: !hasRoomBelow,
    });
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        !buttonRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };
    const closeMenu = () => setOpen(false);
    document.addEventListener("mousedown", handler);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("scroll", closeMenu, true);
    return () => {
      document.removeEventListener("mousedown", handler);
      window.removeEventListener("resize", closeMenu);
      window.removeEventListener("scroll", closeMenu, true);
    };
  }, [open]);

  const timing = getTiming(apt, now);

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        onClick={toggleMenu}
        className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-slate-100 hover:text-slate-900 active:scale-[0.98]"
        aria-label="Tùy chọn"
      >
        <DotsThree size={18} weight="bold" />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label="Tùy chọn lịch hẹn"
            className="fixed z-50 w-56 rounded-xl border border-border bg-white py-1.5 shadow-xl"
            style={{
              left: position.left,
              top: position.top,
              transform: position.opensUpward ? "translateY(-100%)" : undefined,
            }}
          >
            <Link
              href={`/receptionist/appointments/${apt.id}`}
              className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-muted hover:text-brand-dark"
              onClick={() => setOpen(false)}
            >
              <Eye size={13} /> Xem chi tiết
            </Link>
            {apt.patient?.id && (
              <Link
                href={`/receptionist/patients/${apt.patient.id}`}
                className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-muted hover:text-brand-dark"
                onClick={() => setOpen(false)}
              >
                <Eye size={13} /> Hồ sơ bệnh nhân
              </Link>
            )}

            {(apt.status === "PENDING" || apt.status === "CONFIRMED") &&
              timing.canRemind &&
              onSendReminder && (
                <button
                  onClick={() => {
                    onSendReminder(
                      apt.id,
                      apt.patient?.fullName ?? "Bệnh nhân",
                    );
                    setOpen(false);
                  }}
                  className="flex w-full items-center gap-2 whitespace-nowrap px-3 py-2 text-xs font-semibold text-blue-600 transition-colors hover:bg-blue-50 cursor-pointer"
                >
                  <BellSimpleRinging
                    size={13}
                    weight="bold"
                    className="shrink-0"
                  />{" "}
                  Gửi nhắc lịch (Gmail/App)
                </button>
              )}

            {(apt.status === "PENDING" || apt.status === "CONFIRMED") && (
              <>
                <div className="my-1 mx-2 h-px bg-slate-100" />
                <button
                  onClick={() => {
                    onStatusChange(apt.id, "CANCELLED");
                    setOpen(false);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-xs font-semibold text-red-600 transition-colors hover:bg-red-50"
                >
                  <X size={13} /> Khách báo hủy
                </button>
                {timing.canMarkNoShow && (
                  <button
                    onClick={() => {
                      onStatusChange(apt.id, "NO_SHOW");
                      setOpen(false);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-xs font-semibold text-red-600 transition-colors hover:bg-red-50"
                  >
                    <UserMinus size={13} /> Đánh dấu vắng mặt
                  </button>
                )}
                <Link
                  href={`/receptionist/appointments/${apt.id}`}
                  className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-muted hover:text-brand-dark"
                  onClick={() => setOpen(false)}
                >
                  <CalendarDots size={13} /> Đổi lịch
                </Link>
              </>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Filter panel (click-based)
// ---------------------------------------------------------------------------

function FilterPanel({
  open,
  onClose,
  statusFilter,
  onStatusFilter,
  onApply,
  onReset,
}: {
  open: boolean;
  onClose: () => void;
  statusFilter: AppointmentStatus | "";
  onStatusFilter: (s: AppointmentStatus | "") => void;
  onApply: () => void;
  onReset: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={ref}
      className="absolute right-0 top-full z-40 mt-2 w-64 rounded-2xl border border-border bg-white p-4 shadow-xl"
    >
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-xs font-bold text-slate-900">Lọc nâng cao</h3>
        <button
          type="button"
          aria-label="Đóng bộ lọc"
          onClick={onClose}
          className="text-muted-foreground hover:text-slate-900"
        >
          <X size={14} />
        </button>
      </div>

      <div className="space-y-3">
        <div>
          <label className="mb-1.5 block text-xs font-semibold text-muted-foreground">
            Trạng thái
          </label>
          <select
            value={statusFilter}
            onChange={(e) =>
              onStatusFilter(e.target.value as AppointmentStatus | "")
            }
            className="w-full rounded-lg border border-border bg-muted px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
          >
            <option value="">Tất cả trạng thái</option>
            <option value="PENDING">Chờ xác nhận</option>
            <option value="CONFIRMED">Đã xác nhận</option>
            <option value="CANCELLATION_REQUESTED">Chờ xác nhận hủy</option>
            <option value="CHECKED_IN">Đã Check-in</option>
            <option value="IN_PROGRESS">Đang khám</option>
            <option value="COMPLETED">Hoàn thành</option>
            <option value="CANCELLED">Đã hủy</option>
            <option value="NO_SHOW">Vắng mặt</option>
            <option value="RESCHEDULED">Đổi lịch</option>
          </select>
        </div>
      </div>

      <div className="mt-4 flex gap-2 border-t border-slate-100 pt-3">
        <button
          onClick={onReset}
          className="flex-1 rounded-lg px-3 py-2 text-xs font-bold text-muted-foreground transition-colors hover:bg-muted hover:text-slate-900 active:scale-[0.98]"
        >
          Xóa lọc
        </button>
        <button
          onClick={() => {
            onApply();
            onClose();
          }}
          className="flex-1 rounded-lg bg-brand px-3 py-2 text-xs font-bold text-white shadow-sm transition-all hover:bg-brand-dark active:scale-[0.98]"
        >
          Áp dụng
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main Page
// ---------------------------------------------------------------------------

const PAGE_SIZE = 10;

export default function ReceptionistAppointmentsPage() {
  const { showConfirm } = useAppDialog();
  const today = localDateStr();
  const [selectedDate, setSelectedDate] = useState(today);
  const [doctorFilter, setDoctorFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<AppointmentStatus | "">("");
  const [appliedStatus, setAppliedStatus] = useState<AppointmentStatus | "">(
    "",
  );
  const [search, setSearch] = useState("");
  const [showFilter, setShowFilter] = useState(false);
  const [page, setPage] = useState(1);

  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [doctors, setDoctors] = useState<{ id: string; fullName: string }[]>(
    [],
  );
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doctorError, setDoctorError] = useState<string | null>(null);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(() => Date.now());
  const requestId = useRef(0);

  const fetchDoctors = useCallback(() => {
    return apiClient
      .get("/doctors")
      .then((res) => {
        setDoctorError(null);
        const list = Array.isArray(res.data) ? res.data : [];
        setDoctors(
          list.map(
            (d: {
              id: string;
              user?: { fullName?: string };
              fullName?: string;
            }) => ({
              id: d.id,
              fullName: d.user?.fullName ?? d.fullName ?? "Bác sĩ",
            }),
          ),
        );
      })
      .catch(() => {
        setDoctors([]);
        setDoctorError("Không tải được danh sách bác sĩ.");
      });
  }, []);

  useEffect(() => {
    void fetchDoctors();
  }, [fetchDoctors]);

  const fetchAppointments = useCallback(async () => {
    const id = ++requestId.current;
    setRefreshing(true);
    try {
      const params: Record<string, string> = { date: selectedDate };
      if (doctorFilter) params.doctorId = doctorFilter;
      const res = await apiClient.get<ApiAppointment[]>("/appointments", {
        params,
      });
      if (id !== requestId.current) return;
      setError(null);
      setAppointments(mapAppointments(res.data));
      setCurrentTime(Date.now());
    } catch (err) {
      if (id !== requestId.current) return;
      setError(getApiErrorMessage(err, "Không tải được danh sách lịch hẹn."));
    } finally {
      if (id === requestId.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [selectedDate, doctorFilter]);

  useEffect(() => {
    const initial = setTimeout(() => void fetchAppointments(), 0);
    return () => clearTimeout(initial);
  }, [fetchAppointments]);

  const searchQuery = search.trim().toLowerCase();
  const filtered = appointments.filter((a) => {
    if (appliedStatus && a.status !== appliedStatus) return false;
    if (!searchQuery) return true;
    return (
      a.patient?.fullName.toLowerCase().includes(searchQuery) ||
      a.patient?.phone.includes(searchQuery) ||
      a.appointmentCode.toLowerCase().includes(searchQuery) ||
      a.id.toLowerCase().includes(searchQuery) ||
      a.service?.name.toLowerCase().includes(searchQuery)
    );
  });

  const isEmptyDueToSearch =
    searchQuery.length > 0 && filtered.length === 0 && appointments.length > 0;

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  // nav date
  const selectDate = (date: string) => {
    setSelectedDate(date);
    setPage(1);
  };

  const isToday = selectedDate === today;
  const isYesterday = selectedDate === shiftDate(today, -1);
  const isTomorrow = selectedDate === shiftDate(today, 1);

  const handleStatusChange = async (id: string, status: AppointmentStatus) => {
    const currentAppointment = appointments.find(
      (appointment) => appointment.id === id,
    );
    const isCancellationConfirmation =
      status === "CANCELLED" &&
      currentAppointment?.status === "CANCELLATION_REQUESTED";
    if (status === "CANCELLED") {
      const confirmed = await showConfirm({
        title: isCancellationConfirmation
          ? "Xác nhận yêu cầu hủy?"
          : "Hủy lịch hẹn?",
        description: isCancellationConfirmation
          ? "Slot bác sĩ đã được giải phóng. Thao tác này sẽ hoàn tất hồ sơ hủy."
          : "Lịch hẹn này sẽ được chuyển sang trạng thái đã hủy.",
        confirmLabel: isCancellationConfirmation
          ? "Xác nhận hủy"
          : "Hủy lịch hẹn",
        tone: "danger",
      });
      if (!confirmed) return;
    }
    if (status === "NO_SHOW") {
      const confirmed = await showConfirm({
        title: "Đánh dấu bệnh nhân vắng mặt?",
        description: "Xác nhận bệnh nhân đã không đến theo lịch hẹn này.",
        confirmLabel: "Xác nhận vắng mặt",
        tone: "danger",
      });
      if (!confirmed) return;
    }
    if (status === "CHECKED_IN") {
      const confirmed = await showConfirm({
        title: "Xác nhận tiền sử bệnh nhân?",
        description:
          "Tôi đã hỏi và đối chiếu thông tin dị ứng, bệnh nền và thuốc bệnh nhân đang sử dụng.",
        confirmLabel: "Xác nhận và check-in",
      });
      if (!confirmed) return;
    }

    const endpoint = statusEndpoint(status);
    if (!endpoint) return;

    setActionLoading(`${id}:${status}`);
    setError(null);
    try {
      await apiClient.patch(
        `/appointments/${id}/${endpoint}`,
        status === "CANCELLED"
          ? {
              reason: isCancellationConfirmation
                ? "Lễ tân xác nhận yêu cầu hủy của bệnh nhân"
                : "Bệnh nhân yêu cầu hủy",
            }
          : status === "CHECKED_IN"
            ? { medicalHistoryConfirmed: true }
            : undefined,
      );
      if (status === "CONFIRMED") {
        setSuccessToast(
          "Đã xác nhận lịch hẹn và gửi Gmail/In-App cho bệnh nhân!",
        );
        setTimeout(() => setSuccessToast(null), 4000);
      } else if (status === "CHECKED_IN") {
        setSuccessToast(
          "Đã tiếp nhận check-in và gửi Phiếu tiếp đón/Số thứ tự qua Gmail & App!",
        );
        setTimeout(() => setSuccessToast(null), 4000);
      } else if (status === "IN_PROGRESS") {
        setSuccessToast(
          "Đã chuyển ca khám sang Đang điều trị và gửi thông báo mời vào phòng khám!",
        );
        setTimeout(() => setSuccessToast(null), 4000);
      }
      await fetchAppointments();
    } catch (err) {
      setError(getApiErrorMessage(err, "Cập nhật trạng thái thất bại."));
    } finally {
      setActionLoading(null);
    }
  };

  const handleSendReminder = async (id: string, patientName: string) => {
    setActionLoading(`${id}:reminder`);
    setError(null);
    try {
      await apiClient.post(`/appointments/${id}/remind`);
      setSuccessToast(
        `Đã gửi Gmail & Thông báo nhắc lịch đến bệnh nhân ${patientName}!`,
      );
      setTimeout(() => setSuccessToast(null), 4000);
    } catch (err) {
      setError(
        getApiErrorMessage(err, "Không thể gửi nhắc lịch. Thử lại sau."),
      );
    } finally {
      setActionLoading(null);
    }
  };

  const isActionBusy = (id: string, action: AppointmentStatus | "reminder") =>
    actionLoading === `${id}:${action}`;

  // active filter badge count
  const filterCount = [appliedStatus].filter(Boolean).length;

  return (
    <>
      <Header
        title="Lịch hẹn"
        description="Theo dõi và điều phối lịch khám toàn phòng."
      >
        <Link
          href="/receptionist/appointments/new"
          className="inline-flex items-center gap-2 rounded-lg bg-brand px-4 py-2 text-sm font-bold text-white shadow-sm transition-all hover:bg-brand-dark active:scale-[0.98]"
        >
          <CalendarPlus weight="bold" size={16} />
          Tạo lịch / Walk-in
        </Link>
      </Header>

      <div className="bg-muted p-6 space-y-5">
        {/* ── TOOLBAR ──────────────────────────────────────────────── */}
        <div className="flex flex-wrap items-center gap-3">
          {/* Search */}
          <div className="relative min-w-0 flex-1" style={{ maxWidth: 360 }}>
            <MagnifyingGlass
              size={15}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Tên, SĐT, mã lịch, dịch vụ..."
              className="w-full rounded-lg border border-border bg-white py-2 pl-8 pr-4 text-sm font-medium outline-none transition-all focus:border-brand focus:ring-2 focus:ring-brand/20"
            />
          </div>

          {/* Date navigation */}
          <div className="flex items-center rounded-lg border border-border bg-white shadow-sm overflow-hidden">
            <button
              type="button"
              aria-label="Ngày trước"
              onClick={() => selectDate(shiftDate(selectedDate, -1))}
              className="flex h-9 w-8 items-center justify-center text-muted-foreground transition-colors hover:bg-muted hover:text-slate-900"
            >
              <CaretLeft size={15} weight="bold" />
            </button>
            <div className="flex items-center">
              <button
                onClick={() => selectDate(shiftDate(today, -1))}
                className={cn(
                  "px-3 h-9 text-xs font-semibold transition-colors border-x border-border",
                  isYesterday
                    ? "bg-brand text-white"
                    : "text-muted-foreground hover:bg-muted hover:text-slate-900",
                )}
              >
                Hôm qua
              </button>
              <button
                onClick={() => selectDate(today)}
                className={cn(
                  "px-3 h-9 text-xs font-semibold transition-colors border-r border-border",
                  isToday
                    ? "bg-brand text-white"
                    : "text-muted-foreground hover:bg-muted hover:text-slate-900",
                )}
              >
                Hôm nay
              </button>
              <button
                onClick={() => selectDate(shiftDate(today, 1))}
                className={cn(
                  "px-3 h-9 text-xs font-semibold transition-colors",
                  isTomorrow
                    ? "bg-brand text-white"
                    : "text-muted-foreground hover:bg-muted hover:text-slate-900",
                )}
              >
                Ngày mai
              </button>
            </div>
            <button
              type="button"
              aria-label="Ngày sau"
              onClick={() => selectDate(shiftDate(selectedDate, 1))}
              className="flex h-9 w-8 items-center justify-center text-muted-foreground transition-colors hover:bg-muted hover:text-slate-900 border-l border-border"
            >
              <CaretRight size={15} weight="bold" />
            </button>
          </div>

          {/* Date input */}
          <label className="inline-flex items-center gap-2 rounded-lg border border-border bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-sm transition-all hover:bg-muted cursor-pointer">
            <CalendarDots size={15} className="text-brand shrink-0" />
            <input
              type="date"
              aria-label="Chọn ngày"
              value={selectedDate}
              onChange={(e) => {
                if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value))
                  selectDate(e.target.value);
              }}
              className="w-28 bg-transparent outline-none text-xs font-semibold text-slate-700 cursor-pointer"
            />
          </label>

          {/* Doctor filter */}
          <select
            value={doctorFilter}
            aria-label="Lọc theo bác sĩ"
            onChange={(e) => {
              setDoctorFilter(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-border bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-sm outline-none transition-all focus:border-brand focus:ring-2 focus:ring-brand/20 cursor-pointer"
          >
            <option value="">Tất cả bác sĩ</option>
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>
                {formatDoctorName(d.fullName)}
              </option>
            ))}
          </select>

          {/* Refresh */}
          <button
            type="button"
            onClick={() => void fetchAppointments()}
            disabled={refreshing}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-white px-3 text-xs font-semibold text-slate-700 shadow-sm transition-all hover:bg-muted disabled:opacity-50 active:scale-[0.98]"
            title="Làm mới"
          >
            <ArrowClockwise
              size={14}
              className={refreshing ? "animate-spin" : ""}
            />
            Làm mới
          </button>

          {/* Advanced filter */}
          <div className="relative">
            <button
              type="button"
              aria-label="Mở bộ lọc"
              onClick={() => setShowFilter((v) => !v)}
              className={cn(
                "inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold shadow-sm transition-all active:scale-[0.98]",
                filterCount > 0
                  ? "border-brand bg-brand text-white hover:bg-brand-dark"
                  : "border-border bg-white text-slate-700 hover:bg-muted",
              )}
            >
              <Funnel size={14} weight={filterCount > 0 ? "fill" : "regular"} />
              Lọc{filterCount > 0 ? ` (${filterCount})` : ""}
            </button>
            <FilterPanel
              open={showFilter}
              onClose={() => setShowFilter(false)}
              statusFilter={statusFilter}
              onStatusFilter={setStatusFilter}
              onApply={() => {
                setAppliedStatus(statusFilter);
                setPage(1);
              }}
              onReset={() => {
                setStatusFilter("");
                setAppliedStatus("");
                setPage(1);
              }}
            />
          </div>
        </div>

        {/* ── ERROR ─────────────────────────────────────────────────── */}
        {(error || doctorError) && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
            <div className="flex items-center gap-2 min-w-0">
              <Warning weight="fill" size={16} className="shrink-0" />
              <span className="truncate">{error || doctorError}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                if (error) void fetchAppointments();
                if (doctorError) void fetchDoctors();
              }}
              className="inline-flex shrink-0 items-center gap-1.5 font-semibold hover:underline"
            >
              <ArrowClockwise size={14} />
              Thử lại
            </button>
          </div>
        )}

        {/* ── TABLE CARD ────────────────────────────────────────────── */}
        <div className="rounded-2xl border border-border bg-white shadow-sm">
          {/* Sub-header: date label + count */}
          <div className="flex items-center justify-between border-b border-border bg-white px-5 py-3">
            <div className="flex items-center gap-2">
              <CalendarBlank size={15} className="text-brand" />
              <span className="text-sm font-semibold text-brand-dark">
                {formatDateLabel(selectedDate)}
              </span>
            </div>
            {!loading && (
              <span className="text-xs font-medium text-muted-foreground">
                {filtered.length} lịch hẹn
              </span>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm whitespace-nowrap">
              <thead className="border-b border-border bg-muted text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="px-5 py-3 w-36">Thời gian</th>
                  <th className="px-5 py-3">Bệnh nhân</th>
                  <th className="px-5 py-3">Dịch vụ</th>
                  <th className="px-5 py-3">Bác sĩ</th>
                  <th className="px-5 py-3">Trạng thái</th>
                  <th className="px-5 py-3 text-right">Thao tác</th>
                </tr>
              </thead>

              <tbody className="divide-y divide-border/40">
                {loading ? (
                  Array.from({ length: 6 }).map((_, i) => (
                    <TableRowSkeleton key={i} />
                  ))
                ) : isEmptyDueToSearch ? (
                  <tr>
                    <td colSpan={6}>
                      <div className="flex flex-col items-center justify-center gap-3 py-16 text-muted-foreground">
                        <MagnifyingGlass size={36} className="text-slate-300" />
                        <p className="text-sm font-medium">
                          Không tìm thấy kết quả phù hợp
                        </p>
                        <button
                          type="button"
                          onClick={() => setSearch("")}
                          className="text-xs font-bold text-brand hover:underline"
                        >
                          Xóa bộ lọc tìm kiếm
                        </button>
                      </div>
                    </td>
                  </tr>
                ) : paginated.length === 0 ? (
                  <tr>
                    <td colSpan={6}>
                      <div className="flex flex-col items-center justify-center gap-3 py-16 text-muted-foreground">
                        <CalendarBlank size={36} className="text-slate-300" />
                        <p className="text-sm font-medium">
                          Không có lịch hẹn nào
                        </p>
                        <Link
                          href="/receptionist/appointments/new"
                          className="text-xs font-bold text-brand hover:text-brand-dark hover:underline"
                        >
                          + Tạo lịch mới
                        </Link>
                      </div>
                    </td>
                  </tr>
                ) : (
                  paginated.map((apt) => {
                    const name = apt.patient?.fullName ?? "Khách vãng lai";
                    const initials = getInitials(name);
                    const avatarColor = getAvatarColor(name);
                    const confirmBusy = isActionBusy(apt.id, "CONFIRMED");
                    const checkInBusy = isActionBusy(apt.id, "CHECKED_IN");
                    const cancelBusy = isActionBusy(apt.id, "CANCELLED");
                    const reminderBusy = isActionBusy(apt.id, "reminder");
                    const busy =
                      actionLoading?.startsWith(`${apt.id}:`) ?? false;
                    const timing = getTiming(apt, currentTime);

                    return (
                      <tr
                        key={apt.id}
                        className="group transition-colors hover:bg-muted"
                      >
                        {/* Time */}
                        <td className="px-5 py-3.5">
                          <p className="font-mono text-[11px] text-muted-foreground">
                            {apt.appointmentCode}
                          </p>
                          <p className="font-mono text-xs font-bold text-slate-900 mt-0.5">
                            {formatTime(apt.startTime)}
                            {apt.endTime && (
                              <span className="font-normal text-muted-foreground">
                                {" "}
                                - {formatTime(apt.endTime)}
                              </span>
                            )}
                          </p>
                        </td>

                        {/* Patient */}
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-2.5">
                            <div
                              className={cn(
                                "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[11px] font-bold",
                                avatarColor,
                              )}
                            >
                              {initials}
                            </div>
                            <div>
                              <p className="text-sm font-semibold text-slate-900">
                                {name}
                              </p>
                              {apt.patient?.phone && (
                                <p className="font-mono text-xs text-muted-foreground mt-0.5">
                                  {apt.patient.phone}
                                </p>
                              )}
                            </div>
                          </div>
                        </td>

                        {/* Service */}
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-1.5 text-sm text-slate-700">
                            <Stethoscope
                              size={13}
                              className="text-muted-foreground shrink-0"
                            />
                            <span className="font-medium">
                              {apt.service?.name ?? "--"}
                            </span>
                          </div>
                        </td>

                        {/* Doctor */}
                        <td className="px-5 py-3.5">
                          {apt.doctor ? (
                            <span className="inline-flex items-center rounded-md bg-brand-light px-2 py-1 text-xs font-semibold text-brand-dark ring-1 ring-inset ring-brand/20">
                              {formatDoctorName(apt.doctor.fullName)}
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              --
                            </span>
                          )}
                        </td>

                        {/* Status */}
                        <td className="px-5 py-3.5">
                          <AppointmentStatusBadge status={apt.status} />
                        </td>

                        {/* Actions */}
                        <td className="px-5 py-3.5">
                          <div className="flex items-center justify-end gap-2">
                            {/* Primary action button per status */}
                            {apt.status === "PENDING" && timing.canConfirm && (
                              <>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleStatusChange(apt.id, "CONFIRMED")
                                  }
                                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-500 px-3 text-xs font-bold text-white shadow-sm transition-all hover:bg-amber-600 active:scale-[0.98] disabled:opacity-60"
                                >
                                  {confirmBusy ? (
                                    <CircleNotch
                                      size={12}
                                      className="animate-spin"
                                    />
                                  ) : (
                                    <Phone size={12} weight="fill" />
                                  )}
                                  Xác nhận
                                </button>
                                {timing.canCheckIn && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      void handleStatusChange(
                                        apt.id,
                                        "CHECKED_IN",
                                      )
                                    }
                                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-brand bg-white px-3 text-xs font-semibold text-brand shadow-sm transition-all hover:bg-brand/5 active:scale-[0.98] disabled:opacity-60"
                                    title="Check-in trực tiếp (walk-in)"
                                  >
                                    {checkInBusy ? (
                                      <CircleNotch
                                        size={12}
                                        className="animate-spin"
                                      />
                                    ) : (
                                      <UserCircleCheck
                                        size={12}
                                        weight="fill"
                                      />
                                    )}
                                    Check-in
                                  </button>
                                )}
                              </>
                            )}
                            {apt.status === "CONFIRMED" &&
                              timing.canCheckIn && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleStatusChange(
                                      apt.id,
                                      "CHECKED_IN",
                                    )
                                  }
                                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand px-3 text-xs font-bold text-white shadow-sm transition-all hover:bg-brand-dark active:scale-[0.98] disabled:opacity-60"
                                >
                                  {checkInBusy ? (
                                    <CircleNotch
                                      size={12}
                                      className="animate-spin"
                                    />
                                  ) : (
                                    <UserCheck size={12} weight="fill" />
                                  )}
                                  Check-in
                                </button>
                              )}
                            {apt.status === "COMPLETED" &&
                              apt.invoicePending && (
                                <Link
                                  href={`/receptionist/billing${apt.billingInvoiceId ? `?invoiceId=${apt.billingInvoiceId}` : ""}`}
                                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand px-3 text-xs font-bold text-white shadow-sm transition-all hover:bg-brand-dark active:scale-[0.98]"
                                >
                                  <Receipt size={12} weight="fill" /> Thu tiền
                                </Link>
                              )}
                            {apt.status === "CANCELLATION_REQUESTED" && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void handleStatusChange(apt.id, "CANCELLED")
                                }
                                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-rose-600 px-3 text-xs font-bold text-white shadow-sm transition-all hover:bg-rose-700 active:scale-[0.98] disabled:opacity-60"
                              >
                                {cancelBusy ? (
                                  <CircleNotch
                                    size={12}
                                    className="animate-spin"
                                  />
                                ) : (
                                  <X size={12} weight="bold" />
                                )}
                                Xác nhận hủy
                              </button>
                            )}

                            {/* Quick Reminder button */}
                            {(apt.status === "PENDING" ||
                              apt.status === "CONFIRMED") &&
                              timing.canRemind && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleSendReminder(apt.id, name)
                                  }
                                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50/80 px-2.5 text-xs font-bold text-blue-700 shadow-2xs transition-all hover:bg-blue-100 hover:text-blue-800 active:scale-[0.98] disabled:opacity-60 cursor-pointer"
                                  title="Gửi Gmail & Thông báo nhắc lịch cho bệnh nhân"
                                >
                                  {reminderBusy ? (
                                    <CircleNotch
                                      size={12}
                                      className="animate-spin"
                                    />
                                  ) : (
                                    <BellSimpleRinging
                                      size={13}
                                      weight="bold"
                                    />
                                  )}
                                  <span>Nhắc lịch</span>
                                </button>
                              )}

                            {/* 3-dot menu */}
                            <ActionMenu
                              apt={apt}
                              onStatusChange={(id, status) =>
                                void handleStatusChange(id, status)
                              }
                              onSendReminder={handleSendReminder}
                              now={currentTime}
                              disabled={busy}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {!loading && filtered.length > PAGE_SIZE && (
            <div className="flex items-center justify-between border-t border-border bg-muted/40 px-5 py-3">
              <span className="text-xs font-medium text-muted-foreground">
                Hiển thị{" "}
                <span className="font-bold text-slate-900">
                  {(page - 1) * PAGE_SIZE + 1}-
                  {Math.min(page * PAGE_SIZE, filtered.length)}
                </span>{" "}
                /{" "}
                <span className="font-bold text-slate-900">
                  {filtered.length}
                </span>{" "}
                lịch hẹn
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Trang trước"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page === 1}
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-white text-muted-foreground transition-colors hover:bg-muted hover:text-slate-900 disabled:opacity-40 active:scale-[0.98]"
                >
                  <CaretLeft size={14} weight="bold" />
                </button>
                {Array.from({ length: totalPages }, (_, i) => i + 1).map(
                  (n) => (
                    <button
                      type="button"
                      aria-label={`Trang ${n}`}
                      key={n}
                      onClick={() => setPage(n)}
                      className={cn(
                        "flex h-8 w-8 items-center justify-center rounded-lg border text-xs font-bold transition-colors active:scale-[0.98]",
                        page === n
                          ? "border-brand bg-brand text-white shadow-sm"
                          : "border-border bg-white text-muted-foreground hover:bg-muted hover:text-slate-900",
                      )}
                    >
                      {n}
                    </button>
                  ),
                )}
                <button
                  type="button"
                  aria-label="Trang sau"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page === totalPages}
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-white text-muted-foreground transition-colors hover:bg-muted hover:text-slate-900 disabled:opacity-40 active:scale-[0.98]"
                >
                  <CaretRight size={14} weight="bold" />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* SUCCESS TOAST */}
      {successToast && (
        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-2.5 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-800 shadow-xl backdrop-blur-xs animate-in fade-in slide-in-from-bottom-4">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white text-[10px]">
            ✓
          </span>
          <span>{successToast}</span>
          <button
            type="button"
            aria-label="Đóng thông báo"
            onClick={() => setSuccessToast(null)}
            className="ml-2 text-emerald-600 hover:text-emerald-900 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}
    </>
  );
}
