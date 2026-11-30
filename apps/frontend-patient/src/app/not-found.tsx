import Link from "next/link";

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-[#f3f6fb] px-4 text-center">
      <p className="text-6xl font-black tracking-tight text-[#0863c5]">404</p>
      <h1 className="text-xl font-bold text-slate-900">Không tìm thấy trang</h1>
      <p className="max-w-sm text-sm text-slate-500">
        Trang bạn truy cập không tồn tại hoặc đã được di chuyển.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Link
          href="/home"
          className="rounded-xl bg-[#0863c5] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#0752a3]"
        >
          Về trang chủ
        </Link>
        <Link
          href="/appointment"
          className="rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 transition hover:border-slate-300"
        >
          Đặt lịch khám
        </Link>
      </div>
    </main>
  );
}
