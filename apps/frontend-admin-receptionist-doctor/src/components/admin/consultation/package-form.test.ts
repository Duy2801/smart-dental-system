import { describe, expect, it } from "vitest";
import { toPackageForm, validatePackageForm } from "./package-form-modal";

const valid = {
  minutes: "30",
  label: "30 Phút - Tiêu Chuẩn",
  price: "20000",
  description: "Tư vấn tiêu chuẩn",
  tag: "",
  displayOrder: "",
  isActive: true,
};

describe("validatePackageForm", () => {
  it("accepts a complete package", () => {
    expect(validatePackageForm(valid)).toEqual({});
  });

  it("requires the main fields", () => {
    const errors = validatePackageForm(toPackageForm(null));
    expect(Object.keys(errors).sort()).toEqual(["description", "label", "minutes", "price"]);
  });

  it("only allows multiples of 15 minutes up to 120", () => {
    expect(validatePackageForm({ ...valid, minutes: "20" }).minutes).toBeTruthy();
    expect(validatePackageForm({ ...valid, minutes: "135" }).minutes).toBeTruthy();
    expect(validatePackageForm({ ...valid, minutes: "45" }).minutes).toBeUndefined();
  });

  it("rejects negative prices and bad display order", () => {
    expect(validatePackageForm({ ...valid, price: "-1" }).price).toBeTruthy();
    expect(validatePackageForm({ ...valid, displayOrder: "abc" }).displayOrder).toBeTruthy();
  });
});
