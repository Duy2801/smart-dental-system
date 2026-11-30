"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Tabs } from "@/src/components/admin/common";
import { ConsultationSettingsPanel } from "@/src/components/admin/consultation";
import { ServicesPageContent } from "./services-page-content";

const TABS = [
  { id: "services", label: "Dịch vụ nha khoa" },
  { id: "consultation", label: "Tư vấn online" },
];

/** Trang Dịch vụ & Giá: bảng giá dịch vụ khám và gói tư vấn video trực tuyến */
export function ServicesAndConsultationTabs() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const tab = searchParams.get("tab") === "consultation" ? "consultation" : "services";

  const changeTab = (id: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (id === "services") params.delete("tab");
    else params.set("tab", id);
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };

  return (
    <>
      <div className="px-6 pt-6 md:px-8">
        <Tabs tabs={TABS} active={tab} onChange={changeTab} />
      </div>
      {tab === "services" ? (
        <ServicesPageContent />
      ) : (
        <div className="p-6 md:p-8">
          <ConsultationSettingsPanel />
        </div>
      )}
    </>
  );
}
