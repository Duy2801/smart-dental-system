"use client";

import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";

/** Panel ảnh bên trái (chỉ hiện trên desktop) */
function AuthShowcase() {
  return (
    <aside className="relative hidden lg:flex h-full flex-col justify-between overflow-hidden rounded-[28px] bg-[#062447]">
      <Image
        src="/auth-dental-clinic.jpg"
        alt="Phòng khám nha khoa hiện đại"
        fill
        priority
        sizes="50vw"
        className="object-cover object-center"
      />
      {/* Lớp phủ gradient tinh tế để chữ trắng nổi bật trên nền ảnh */}
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-linear-to-t from-[#041d3a]/90 via-[#041d3a]/30 to-[#041d3a]/25"
      />

      <div className="relative z-10 p-8 xl:p-10">
        <span className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/12 px-3.5 py-1.5 text-xs font-semibold text-white backdrop-blur-md">
          <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]" />
          Smart Dental System • Nha khoa kỹ thuật số
        </span>
      </div>

      <div className="relative z-10 p-8 xl:p-11 text-white">
        <h2 className="max-w-md text-3xl xl:text-[34px] font-black leading-tight tracking-tight">
          Nụ cười khỏe mạnh bắt đầu từ hôm nay.
        </h2>
        <p className="mt-3 max-w-md text-sm leading-relaxed text-white/85">
          Đặt lịch khám, tư vấn trực tuyến và theo dõi hồ sơ điều trị — tất cả trong một tài khoản.
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-2">
          {["Đặt lịch 24/7", "Tư vấn Video 1-1", "Bệnh án điện tử"].map((item) => (
            <span
              key={item}
              className="rounded-full border border-white/20 bg-white/12 px-3 py-1 text-xs font-semibold text-white/95 backdrop-blur-md"
            >
              {item}
            </span>
          ))}
        </div>
      </div>
    </aside>
  );
}

function AuthFooter() {
  return (
    <footer className="w-full px-5 sm:px-8 py-3 tall:py-4 text-xs text-slate-500 shrink-0">
      <div className="mx-auto flex max-w-[470px] lg:max-w-none flex-col sm:flex-row items-center justify-between gap-2">
        <p className="text-center sm:text-left">© 2026 Smart Dental System.</p>
        <nav aria-label="Thông tin pháp lý" className="flex items-center gap-5 font-semibold text-slate-600">
          <Link href="/privacy" className="transition hover:text-[#0863c5]">
            Bảo mật
          </Link>
          <Link href="/terms" className="transition hover:text-[#0863c5]">
            Điều khoản
          </Link>
        </nav>
      </div>
    </footer>
  );
}

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:h-dvh w-full grid-cols-[minmax(0,1fr)] lg:grid-cols-2 lg:gap-3 lg:p-3 bg-white text-slate-900 antialiased selection:bg-blue-600 selection:text-white">
      <AuthShowcase />

      {/* Cột form: nền xám xanh dịu có ánh sáng nhẹ để card trắng nổi khối cân đối */}
      <div className="flex min-h-dvh lg:min-h-0 flex-col bg-white sm:bg-[#f4f7fb] lg:rounded-[28px] lg:border lg:border-slate-200/70 lg:bg-[radial-gradient(ellipse_at_top_right,rgba(8,99,197,0.08),transparent_55%),linear-gradient(180deg,#f7faff_0%,#f2f6fc_100%)] lg:overflow-y-auto">
        <header className="flex w-full items-center justify-between px-5 sm:px-8 pt-3.5 sm:pt-4 tall:pt-6 shrink-0">
          <Link
            href="/home"
            className="group inline-flex items-center gap-2 rounded-full border border-slate-200/90 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 shadow-2xs transition-all duration-200 hover:border-blue-300 hover:text-[#0863c5] active:scale-95"
          >
            <svg
              className="h-3.5 w-3.5 transition-transform duration-200 group-hover:-translate-x-0.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth="2.5"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 19.5L3 12m0 0l7.5-7.5M3 12h18" />
            </svg>
            <span>Trang chủ</span>
          </Link>

          <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-white/80 px-3 py-1 text-[11px] font-semibold text-slate-500 ring-1 ring-slate-200/80">
            Cổng bệnh nhân
          </span>
        </header>

        <main className="flex flex-1 w-full items-center justify-center px-0 py-2 sm:px-6 sm:py-3 tall:py-6">
          <div className="w-full h-full sm:h-auto sm:max-w-[470px] flex flex-col justify-center">
            {children}
          </div>
        </main>

        <AuthFooter />
      </div>
    </div>
  );
}
