import type { BookingDate } from "../../types";

type SchedulePickerProps = {
  dates: BookingDate[];
  times: string[];
  blockedTimes?: string[];
  blockedRanges?: string[];
  slotIntervalMinutes?: number;
  selectedDateId: string;
  selectedTime: string;
  onSelectDate: (id: string) => void;
  onSelectTime: (time: string) => void;
};

export function SchedulePicker({
  dates,
  times,
  blockedTimes = [],
  blockedRanges = [],
  slotIntervalMinutes = 30,
  selectedDateId,
  selectedTime,
  onSelectDate,
  onSelectTime,
}: SchedulePickerProps) {
  // Chưa chọn ngày thì chưa hiện giờ, tránh hiểu nhầm là giờ trống của một ngày nào đó
  const visibleTimes = selectedDateId
    ? Array.from(new Set([...times, ...blockedTimes])).sort(
        (left, right) => toMinutes(left) - toMinutes(right),
      )
    : [];

  return (
    <fieldset>
      <legend className="sr-only">Chọn lịch trình và giờ khám</legend>
      <div className="grid overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm md:grid-cols-[1.1fr_0.9fr]">
        <div className="border-b border-slate-100 p-3.5 sm:p-4 md:border-b-0 md:border-r">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-slate-800">
              15 ngày gần nhất
            </h3>
            <span className="text-[10px] font-semibold text-slate-400">
              Chọn ngày khám
            </span>
          </div>

          <div className="mt-3 grid grid-cols-7 gap-1 text-center">
            {dates.map((date) => {
              const selected = date.id === selectedDateId;
              return (
                <button
                  key={date.id}
                  type="button"
                  disabled={!date.isOpen}
                  onClick={() => onSelectDate(date.id)}
                  aria-pressed={selected}
                  title={date.isOpen ? "Có lịch làm việc" : "Phòng khám nghỉ"}
                  className={`mx-auto grid h-12 w-full max-w-[40px] place-items-center rounded-lg text-xs font-semibold transition ${selected
                      ? "bg-[#0863c5] text-white shadow-md shadow-blue-200"
                      : date.isOpen
                        ? "text-slate-600 hover:bg-blue-50 hover:text-[#0863c5]"
                        : "cursor-not-allowed bg-slate-50 text-slate-300 line-through"
                    }`}
                >
                  <span className="text-[9px] font-bold uppercase">
                    {date.weekday}
                  </span>
                  <span>{Number(date.day)}</span>
                  <span className="text-[8px] font-medium">{date.month}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="p-3.5 sm:p-4 flex flex-col min-h-0">
          <h3 className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-500">
            Khung giờ còn trống
          </h3>
          {(() => {
            const uniqueBlockedRanges = Array.from(new Set(blockedRanges));
            return uniqueBlockedRanges.length ? (
              <div className="mt-2 rounded-lg border border-slate-200 bg-slate-100 px-2.5 py-1.5">
                <p className="text-[9px] font-bold uppercase tracking-[0.08em] text-slate-500">
                  Bạn đã có lịch trong các khoảng:
                </p>
                <p className="mt-0.5 text-[11px] font-medium text-slate-700">
                  {uniqueBlockedRanges.join(", ")}
                </p>
              </div>
            ) : null;
          })()}
          <div className="mt-3 grid max-h-48 grid-cols-2 gap-2 overflow-y-auto pr-1">
            {!selectedDateId ? (
              <p className="col-span-2 rounded-lg bg-blue-50 px-3 py-2.5 text-center text-xs font-semibold text-[#0863c5]">
                Chọn ngày khám để xem khung giờ còn trống.
              </p>
            ) : visibleTimes.length === 0 ? (
              <p className="col-span-2 rounded-lg bg-amber-50 px-3 py-2.5 text-center text-xs font-semibold text-amber-700">
                Ngày này không còn khung giờ hợp lệ.
              </p>
            ) : null}
            {visibleTimes.map((time) => {
              const selected = time === selectedTime;
              const blocked = blockedTimes.includes(time);
              return (
                <button
                  key={time}
                  type="button"
                  disabled={blocked}
                  onClick={() => onSelectTime(time)}
                  aria-pressed={selected}
                  title={blocked ? "Bạn đã có lịch ở khung giờ này" : undefined}
                  className={`rounded-lg border px-2 py-2 text-xs font-semibold transition ${blocked
                      ? "cursor-not-allowed border-slate-300 bg-slate-200 text-slate-500"
                      : selected
                        ? "border-[#0863c5] bg-blue-50 text-[#0863c5] ring-1 ring-blue-100"
                        : "border-slate-200 bg-white text-slate-500 hover:border-blue-200"
                    }`}
                >
                  <span className="block">{time}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </fieldset>
  );
}

function toMinutes(time: string) {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}
