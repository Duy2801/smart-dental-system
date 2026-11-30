import { useQuery } from '@tanstack/react-query';
import { useNavigation } from '@react-navigation/native';
import React, { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { Text } from 'react-native-paper';
import { useSelector } from 'react-redux';
import { Screen } from '~src/components/ui';
import { SCREEN_NAME } from '~src/constants/screenName';
import { LoginRequiredView } from '~src/features/auth/components/LoginRequiredView';
import { getClinicConfigInfo } from '~src/features/home/api';
import { FloatingChatButton } from '~src/features/home/components/FloatingChatButton';
import { PatientDrawerModal } from '~src/features/home/components/PatientDrawerModal';
import { PatientHomeHeader } from '~src/features/home/components/PatientHomeHeader';
import { PatientFooter } from '~src/features/home/components/PatientFooter';
import { usePatientDrawerActions } from '~src/features/home/hooks/usePatientDrawerActions';
import { CACHE_TIMES, queryKeys } from '~src/config/queryClient';
import type { RootState } from '~src/reducers/store';
import { MedicalVisitCard } from '../components/MedicalVisitCard';
import { PatientAdminCard } from '../components/PatientAdminCard';
import {
  RecordPatientHeader,
  type BadgeTone,
  type HeaderEpisode,
  type HeaderRecordGroup,
} from '../components/RecordPatientHeader';
import { RecordSectionTabs } from '../components/RecordSectionTabs';
import { StepInvoiceModal } from '../components/StepInvoiceModal';
import { usePatientRecordsData } from '../hooks/usePatientRecordsData';
import { cleanRecordTitle, detectTreatmentCategory, formatShortDate } from '../api';
import type { TimelineStepView, TreatmentPlanRecord } from '../types';
import { buildRecordGroups } from '../utils/recordGroups';

const planStatusBadges: Record<string, { label: string; tone: BadgeTone }> = {
  PLANNED: { label: 'Đã lên kế hoạch', tone: 'slate' },
  IN_PROGRESS: { label: 'Đang điều trị', tone: 'blue' },
  COMPLETED: { label: 'Hoàn thành', tone: 'green' },
  CANCELLED: { label: 'Đã hủy', tone: 'rose' },
};

/** Ngày đại diện cho phác đồ: ngày bắt đầu, nếu chưa có thì ngày sớm nhất của các bước. */
function getPlanSortDate(plan: TreatmentPlanRecord | undefined) {
  if (!plan) return null;
  if (plan.startDate) return plan.startDate;
  const stepDates = plan.steps
    .flatMap(step => [
      step.completedAt,
      step.expectedDate,
      ...(step.appointments ?? []).map(appointment => appointment.scheduledAt),
    ])
    .filter((value): value is string => Boolean(value))
    .sort();
  return stepDates[0] ?? null;
}

export function PatientRecordsScreen() {
  const navigation = useNavigation<any>();
  const user = useSelector((state: RootState) => state.login?.user ?? null);
  const { handleDrawerNavigate, handleLogout } = usePatientDrawerActions();

  const {
    isLoggedIn,
    isHydrated,
    profiles,
    activePatientId,
    setActivePatientId,
    recordsData,
    treatments,
    isLoading,
    recordsLoading,
    isRefetching,
    summaryError,
    plansError,
    refetch,
  } = usePatientRecordsData();

  const [selectedGroupKey, setSelectedGroupKey] = useState('');
  const [selectedEpisodeId, setSelectedEpisodeId] = useState('');
  // useMemo để mảng rỗng mặc định giữ nguyên tham chiếu giữa các lần render
  const visits = useMemo(
    () => recordsData?.medicalRecords ?? [],
    [recordsData?.medicalRecords],
  );
  const rawPlans = recordsData?.treatmentPlans;

  // Gom hồ sơ theo dịch vụ: mỗi dịch vụ 1 mục, bên trong là các lần điều trị (phác đồ / lần khám lẻ)
  const recordGroups: HeaderRecordGroup[] = useMemo(() => {
    const planById = new Map((rawPlans ?? []).map(plan => [plan.id, plan]));

    const planInputs = treatments.map(t => {
      const raw = planById.get(t.id);
      const title = cleanRecordTitle(t.title, t.category);
      const badge = (raw && planStatusBadges[raw.status]) || { label: 'Phác đồ', tone: 'blue' as const };
      const sortDate = getPlanSortDate(raw);
      const episode: HeaderEpisode = {
        id: `plan:${t.id}`,
        isPlan: true,
        title,
        category: t.category || detectTreatmentCategory(t.title),
        date: sortDate ? formatShortDate(sortDate) : 'Chưa có ngày',
        recordDate: t.date,
        doctor: t.doctor,
        statusLabel: badge.label,
        statusTone: badge.tone,
        summary: t.tooth && t.tooth !== 'Theo chỉ định' ? `Răng ${t.tooth}` : null,
      };
      return {
        id: episode.id,
        label: title,
        sortDate,
        serviceAliases: [
          ...(raw?.steps ?? []).flatMap(step => (step.appointments ?? []).map(appointment => appointment.service)),
          ...(Array.isArray(raw?.items)
            ? raw.items.map(entry => (entry?.service ? String(entry.service) : ''))
            : []),
        ].filter(Boolean),
        linkedRecordIds: (raw?.steps ?? []).flatMap(step =>
          (step.medicalRecords ?? []).map(record => record.id),
        ),
        payload: episode,
      };
    });

    const visitInputs = visits.map(visit => {
      const title = cleanRecordTitle(visit.diagnosis || visit.service, visit.service);
      const episode: HeaderEpisode = {
        id: `visit:${visit.id}`,
        isPlan: false,
        title,
        category: visit.service || detectTreatmentCategory(visit.diagnosis || ''),
        date: formatShortDate(visit.createdAt),
        recordDate: formatShortDate(visit.createdAt),
        doctor: visit.doctor || 'Bác sĩ chuyên khoa',
        statusLabel: 'Khám lẻ',
        statusTone: 'amber',
        summary: visit.diagnosis?.trim() || visit.chiefComplaint?.trim() || null,
      };
      return {
        id: episode.id,
        recordId: visit.id,
        service: visit.service,
        label: title,
        sortDate: visit.createdAt,
        linkedToPlanStep: Boolean(visit.treatmentPlanStepId),
        payload: episode,
      };
    });

    return buildRecordGroups(planInputs, visitInputs).map(group => ({
      key: group.key,
      label: group.label,
      episodes: group.episodes.map(episode => episode.payload),
    }));
  }, [treatments, visits, rawPlans]);

  const activeGroup =
    recordGroups.find(group => group.key === selectedGroupKey) ?? recordGroups[0];
  const activeRecord =
    activeGroup?.episodes.find(episode => episode.id === selectedEpisodeId) ??
    activeGroup?.episodes[0];
  const activeRecordId = activeRecord?.id;
  const selectedTreatment = treatments.find(treatment => `plan:${treatment.id}` === activeRecordId);
  const selectedVisit = visits.find(visit => `visit:${visit.id}` === activeRecordId);

  const handleSelectPatient = useCallback(
    (patientId: string) => {
      setActivePatientId(patientId);
      setSelectedGroupKey('');
      setSelectedEpisodeId('');
    },
    [setActivePatientId],
  );
  const handleSelectGroup = useCallback((groupKey: string) => {
    setSelectedGroupKey(groupKey);
    setSelectedEpisodeId('');
  }, []);

  const clinicQuery = useQuery({
    queryKey: queryKeys.clinicConfig,
    queryFn: getClinicConfigInfo,
    staleTime: CACHE_TIMES.CLINIC_CONFIG.staleTime,
    gcTime: CACHE_TIMES.CLINIC_CONFIG.gcTime,
  });

  const [drawerVisible, setDrawerVisible] = useState(false);
  const [invoiceModalVisible, setInvoiceModalVisible] = useState(false);
  const [selectedStepForInvoice, setSelectedStepForInvoice] =
    useState<TimelineStepView | null>(null);

  const handleOpenInvoiceModal = useCallback((step: TimelineStepView) => {
    setSelectedStepForInvoice(step);
    setInvoiceModalVisible(true);
  }, []);

  const handleCloseInvoiceModal = useCallback(() => {
    setInvoiceModalVisible(false);
    setSelectedStepForInvoice(null);
  }, []);

  return (
    <Screen>
      {/* Top Header Bar */}
      <PatientHomeHeader
        hasNotification={true}
        onMenuPress={() => setDrawerVisible(true)}
        onNotificationPress={() =>
          navigation.navigate(SCREEN_NAME.PATIENT_NOTIFICATIONS as never)
        }
        user={user}
      />

      {isHydrated && !isLoggedIn ? (
        <LoginRequiredView
          actionLabel="Đăng nhập để xem hồ sơ"
          description="Đăng nhập để xem phác đồ điều trị, lịch sử khám và thông tin y tế của bạn."
          icon="file-medical"
          title="Hồ sơ bệnh án"
        />
      ) : (
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContainer}
        refreshControl={
          <RefreshControl
            refreshing={isRefetching}
            onRefresh={refetch}
            colors={['#0863c5']}
            tintColor="#0863c5"
          />
        }
      >
        {isLoading ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator color="#0863c5" size="large" />
            <Text style={styles.loadingText}>
              Đang tải hồ sơ bệnh án & phác đồ điều trị...
            </Text>
          </View>
        ) : (
          <View style={styles.contentSection}>
            {/* 1. Header & Family Profiles & Record Selector */}
            <RecordPatientHeader
              profiles={profiles}
              selectedPatientId={activePatientId}
              onSelectPatient={handleSelectPatient}
              recordGroups={recordGroups}
              activeGroupKey={activeGroup?.key}
              onSelectGroup={handleSelectGroup}
              activeEpisodeId={activeRecordId}
              onSelectEpisode={setSelectedEpisodeId}
            />

            {recordsLoading && recordGroups.length === 0 ? (
              <View style={styles.loadingContainer}>
                <ActivityIndicator color="#0863c5" size="small" />
                <Text style={styles.loadingText}>Đang tải hồ sơ bệnh án...</Text>
              </View>
            ) : null}

            {(summaryError || plansError) && !recordsLoading && recordGroups.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyTitle}>Không tải được hồ sơ bệnh án</Text>
                <Text style={styles.emptySub}>Kéo xuống để thử lại.</Text>
              </View>
            ) : null}

            {recordsData?.patient ? <PatientAdminCard patient={recordsData.patient} recordDate={activeRecord?.recordDate} /> : null}

            {/* 3. Detailed Treatment Card */}
            {selectedVisit ? <MedicalVisitCard record={selectedVisit} /> : selectedTreatment && recordsData ? (
              <View style={styles.detailSection}>
                {/* 4 Feature Tabs: Workflow, Prescriptions, Images, Invoices */}
                <RecordSectionTabs
                  treatment={selectedTreatment}
                  recordsData={recordsData}
                  onOpenInvoiceModal={handleOpenInvoiceModal}
                />
              </View>
            ) : !recordsLoading && !summaryError && !plansError ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyTitle}>Chưa có hồ sơ bệnh án</Text>
                <Text style={styles.emptySub}>
                  Hồ sơ sẽ xuất hiện sau khi phòng khám ghi nhận lần khám hoặc lập phác đồ điều trị.
                </Text>
              </View>
            ) : null}
          </View>
        )}

        {/* 4. Clinic Footer */}
        <View style={styles.footerContainer}>
          <PatientFooter clinic={clinicQuery.data} />
        </View>
      </ScrollView>
      )}

      {/* Floating Chat Button */}
      <FloatingChatButton />

      {/* Step Invoice Modal */}
      <StepInvoiceModal
        visible={invoiceModalVisible}
        step={selectedStepForInvoice}
        onClose={handleCloseInvoiceModal}
      />

      {/* Drawer */}
      <PatientDrawerModal
        clinicPhone={clinicQuery.data?.phone}
        isOpen={drawerVisible}
        onClose={() => setDrawerVisible(false)}
        onNavigate={handleDrawerNavigate}
        onLogout={handleLogout}
        user={user}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  contentSection: {
    marginTop: 4,
  },
  detailSection: {
    marginTop: 6,
  },
  emptyCard: {
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderColor: '#CBD5E1',
    borderRadius: 20,
    borderStyle: 'dashed',
    borderWidth: 1.5,
    marginVertical: 20,
    padding: 24,
  },
  emptySub: {
    color: '#64748B',
    fontSize: 12,
    lineHeight: 18,
    marginTop: 4,
    textAlign: 'center',
  },
  emptyTitle: {
    color: '#0F172A',
    fontSize: 15,
    fontWeight: '800',
    marginTop: 6,
  },
  footerContainer: {
    marginHorizontal: -16,
    marginTop: 16,
  },
  loadingContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: 64,
  },
  loadingText: {
    color: '#64748B',
    fontSize: 12,
    fontWeight: '600',
    marginTop: 12,
  },
  scrollContainer: {
    paddingBottom: 0,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
});

export default PatientRecordsScreen;
