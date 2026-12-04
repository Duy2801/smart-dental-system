"use client";

import Image from "next/image";
import Link from "next/link";
import type { FormEventHandler } from "react";
import { FormField } from "../common/FormField";
import { PrimaryButton } from "../common/PrimaryButton";
import { useClinicConfigQuery } from "@/features/dashboard/home/hooks/useHomeQueries";

// Tài khoản test chỉ điền sẵn khi chạy dev (next dev), bản build production để trống
const IS_DEV = process.env.NODE_ENV === "development";
const DEV_EMAIL = IS_DEV ? "patient01@smartdental.test" : undefined;
const DEV_PASSWORD = IS_DEV ? "Test@123456" : undefined;

type LoginFormProps = {
  passwordVisible: boolean;
  error: string | null;
  submitting: boolean;
  onTogglePassword: () => void;
  onSubmit: FormEventHandler<HTMLFormElement>;
  onGoogleClick?: () => void;
  googleSubmitting?: boolean;
};

export function LoginForm({
  passwordVisible,
  error,
  submitting,
  onTogglePassword,
  onSubmit,
  onGoogleClick,
  googleSubmitting,
}: LoginFormProps) {
  const { data: clinic } = useClinicConfigQuery();
  const logoSrc = clinic?.logoUrl?.trim() ? clinic.logoUrl : "/clinic-logo.png";
  const clinicName = clinic?.name || "Smart Dental Clinic";

  return (
    <section className="w-full flex-1 sm:flex-initial flex flex-col justify-center rounded-none sm:rounded-3xl border-0 sm:border sm:border-slate-200/80 bg-white px-6 py-6 sm:px-9 sm:py-7 tall:py-9 shadow-none sm:shadow-[0_20px_50px_-20px_rgba(15,23,42,0.12)] transition-all">
      {/* Brand Header */}
      <div className="mb-5 tall:mb-7 text-center">
        <div className="mx-auto mb-3 tall:mb-4 inline-flex items-center gap-2.5 rounded-full bg-blue-50/90 px-3.5 py-1.5 ring-1 ring-blue-100/90 shadow-2xs">
          <span className="grid h-6 w-6 place-items-center overflow-hidden rounded-full bg-white shadow-2xs">
            <Image
              src={logoSrc}
              alt={`Logo ${clinicName}`}
              width={24}
              height={24}
              unoptimized
              priority
              className="h-5 w-5 object-contain"
            />
          </span>
          <span className="text-xs font-bold tracking-tight text-[#0863c5]">
            {clinicName}
          </span>
        </div>

        <h1 className="text-2xl sm:text-[26px] font-black tracking-tight text-slate-900">
          Đăng nhập tài khoản
        </h1>
        <p className="mt-2 text-xs sm:text-sm leading-relaxed text-slate-500">
          Chào mừng trở lại! Vui lòng nhập thông tin để tiếp tục.
        </p>
      </div>

      <form className="space-y-4" onSubmit={onSubmit}>
        <FormField
          label="Địa chỉ Email"
          icon="mail"
          name="email"
          type="email"
          defaultValue={DEV_EMAIL}
          placeholder="example@gmail.com"
          autoComplete="email"
          className="h-11 tall:h-12"
          required
        />
        <FormField
          label="Mật khẩu"
          icon="lock"
          type="password"
          name="password"
          defaultValue={DEV_PASSWORD}
          placeholder="Nhập mật khẩu của bạn"
          autoComplete="current-password"
          passwordVisible={passwordVisible}
          onTogglePassword={onTogglePassword}
          className="h-11 tall:h-12"
          required
          hint={
            <Link
              href="/auth/forgot-password"
              className="text-xs font-semibold text-[#0863c5] transition hover:underline"
            >
              Quên mật khẩu?
            </Link>
          }
        />

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50/90 p-3 text-xs font-semibold text-red-600 animate-in fade-in"
          >
            <svg
              className="mt-0.5 h-4 w-4 shrink-0 text-red-500"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
            <span>{error}</span>
          </div>
        )}

        <div className="pt-1.5 tall:pt-2">
          <PrimaryButton
            type="submit"
            className="h-11 tall:h-12 text-sm"
            disabled={submitting || googleSubmitting}
          >
            {submitting ? (
              <span className="inline-flex items-center gap-2">
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                Đang xác thực...
              </span>
            ) : (
              <span className="inline-flex items-center gap-2">
                <span>Đăng nhập ngay</span>
                <svg
                  aria-hidden="true"
                  className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth="2.4"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3" />
                </svg>
              </span>
            )}
          </PrimaryButton>
        </div>
      </form>

      <div className="my-5 tall:my-6 flex items-center gap-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
        <span className="h-px flex-1 bg-slate-200/80" />
        <span>Hoặc tiếp tục với</span>
        <span className="h-px flex-1 bg-slate-200/80" />
      </div>

      <button
        type="button"
        onClick={onGoogleClick}
        disabled={submitting || googleSubmitting}
        className="flex h-11 tall:h-12 w-full items-center justify-center gap-3 rounded-xl border border-slate-200/90 bg-white text-sm font-semibold text-slate-700 shadow-2xs transition-all duration-200 hover:border-slate-300 hover:bg-slate-50/90 hover:shadow-xs focus:outline-none focus:ring-4 focus:ring-slate-100 active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-60"
      >
        {googleSubmitting ? (
          <span className="inline-flex items-center gap-2 text-slate-500">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-[#4285F4]" />
            Đang xác thực Google...
          </span>
        ) : (
          <>
            <svg className="h-4.5 w-4.5 shrink-0" viewBox="0 0 24 24">
              <path
                fill="#4285F4"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
              />
              <path
                fill="#34A853"
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              />
              <path
                fill="#FBBC05"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
              />
              <path
                fill="#EA4335"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
              />
            </svg>
            <span>Tiếp tục với Google</span>
          </>
        )}
      </button>

      <p className="mt-5 tall:mt-7 border-t border-slate-100 pt-4 tall:pt-5 text-center text-xs sm:text-sm text-slate-500">
        Chưa có tài khoản?{" "}
        <Link
          href="/auth/register"
          className="font-bold text-[#0863c5] transition hover:underline"
        >
          Đăng ký tài khoản bệnh nhân
        </Link>
      </p>
    </section>
  );
}
