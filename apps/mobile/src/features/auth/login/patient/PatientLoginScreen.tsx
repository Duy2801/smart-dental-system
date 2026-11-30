import React from 'react';
import LoginForm from '../components/LoginForm';

// Tài khoản test chỉ điền sẵn khi chạy bản dev, bản release để trống
const DEV_EMAIL = __DEV__ ? 'patient01@smartdental.test' : '';
const DEV_PASSWORD = __DEV__ ? 'Test@123456' : '';

const PatientLoginScreen = () => (
  <LoginForm
    accentColor="#0875D1"
    initialEmail={DEV_EMAIL}
    initialPassword={DEV_PASSWORD}
    role="PATIENT"
    showPatientActions
    subtitle="Chào mừng trở lại! Vui lòng nhập thông tin để tiếp tục."
    title="Đăng nhập tài khoản"
  />
);

export default PatientLoginScreen;
