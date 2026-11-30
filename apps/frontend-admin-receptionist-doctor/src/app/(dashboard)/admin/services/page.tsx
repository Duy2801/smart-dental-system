import { Suspense } from "react";
import { Header } from "@/src/components/layout/header";
import { ServicesAndConsultationTabs } from "@/src/components/admin/service_pricing";

export default function AdminServicesPage() {
  return (
    <>
      <Header
        title="Dịch vụ & Bảng giá"
        description="Quản lý dịch vụ nha khoa, bảng giá và gói tư vấn online"
      />
      <Suspense fallback={null}>
        <ServicesAndConsultationTabs />
      </Suspense>
    </>
  );
}
