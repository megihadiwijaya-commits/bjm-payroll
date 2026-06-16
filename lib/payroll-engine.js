// ================================================================
//  BJM PAYROLL ENGINE — Kalkulasi Gaji Otomatis
//  Referensi:
//    - PP No. 58 Tahun 2023  → TER (Tarif Efektif Rata-rata) PPh 21
//    - PP No. 44 Tahun 2015  → BPJS Ketenagakerjaan
//    - PP No. 82 Tahun 2018  → BPJS Kesehatan
// ================================================================

'use strict';

// ─────────────────────────────────────────────────────────────
// KONSTANTA BPJS
// ─────────────────────────────────────────────────────────────
const BPJS = {
  // Ketenagakerjaan — Jaminan Hari Tua (JHT)
  JHT_EMP:     0.020,    // 2%   porsi karyawan
  JHT_EMP2:    0.037,    // 3.7% porsi perusahaan

  // Ketenagakerjaan — Jaminan Pensiun (JP)
  JP_EMP:      0.010,    // 1%   porsi karyawan
  JP_EMP2:     0.020,    // 2%   porsi perusahaan
  JP_MAX_BASE: 9_559_600, // batas atas upah JP (2024)

  // Kesehatan (JKN)
  KES_EMP:     0.010,    // 1%   porsi karyawan
  KES_EMP2:    0.040,    // 4%   porsi perusahaan
  KES_MAX_BASE: 12_000_000, // batas atas upah JKN
};

// ─────────────────────────────────────────────────────────────
// TABEL TER PP 58/2023
// Kategori ditentukan oleh status PTKP:
//   A → TK/0
//   B → TK/1, TK/2, TK/3, K/0
//   C → K/1, K/2, K/3
// ─────────────────────────────────────────────────────────────
const TER_TABLE = {
  A: [
    { max:  5_400_000, rate: 0.0000 },
    { max:  5_650_000, rate: 0.0025 },
    { max:  6_100_000, rate: 0.0050 },
    { max:  7_500_000, rate: 0.0075 },
    { max:  8_550_000, rate: 0.0100 },
    { max:  9_650_000, rate: 0.0125 },
    { max: 10_050_000, rate: 0.0150 },
    { max: 10_350_000, rate: 0.0175 },
    { max: 10_700_000, rate: 0.0200 },
    { max: 11_050_000, rate: 0.0225 },
    { max: 11_600_000, rate: 0.0250 },
    { max: 12_500_000, rate: 0.0275 },
    { max: 13_750_000, rate: 0.0300 },
    { max: 14_550_000, rate: 0.0325 },
    { max: 16_400_000, rate: 0.0350 },
    { max: 26_450_000, rate: 0.0375 },
    { max: 28_000_000, rate: 0.0400 },
    { max: Infinity,   rate: 0.0500 },
  ],
  B: [
    { max:  6_200_000, rate: 0.0000 },
    { max:  6_500_000, rate: 0.0025 },
    { max:  7_250_000, rate: 0.0050 },
    { max:  8_550_000, rate: 0.0075 },
    { max:  9_650_000, rate: 0.0100 },
    { max: 10_350_000, rate: 0.0125 },
    { max: 10_700_000, rate: 0.0150 },
    { max: 11_050_000, rate: 0.0175 },
    { max: 12_500_000, rate: 0.0200 },
    { max: 14_550_000, rate: 0.0250 },
    { max: 16_400_000, rate: 0.0300 },
    { max: 26_450_000, rate: 0.0350 },
    { max: Infinity,   rate: 0.0450 },
  ],
  C: [
    { max:  6_600_000, rate: 0.0000 },
    { max:  6_950_000, rate: 0.0025 },
    { max:  8_050_000, rate: 0.0050 },
    { max:  8_550_000, rate: 0.0075 },
    { max:  9_650_000, rate: 0.0100 },
    { max: 10_350_000, rate: 0.0125 },
    { max: 10_700_000, rate: 0.0150 },
    { max: 11_050_000, rate: 0.0175 },
    { max: 14_550_000, rate: 0.0200 },
    { max: 16_400_000, rate: 0.0250 },
    { max: Infinity,   rate: 0.0350 },
  ],
};

// ─────────────────────────────────────────────────────────────
// HELPER: Ambil TER rate berdasarkan kategori dan gaji bruto
// ─────────────────────────────────────────────────────────────
function getTerRate(category, grossMonthly) {
  const table = TER_TABLE[category] ?? TER_TABLE.A;
  const bracket = table.find(b => grossMonthly <= b.max);
  return bracket?.rate ?? 0;
}

// ─────────────────────────────────────────────────────────────
// HELPER: Kalkulasi Uang Lembur
// PP 35/2021: Jam 1 = 1.5×, Jam 2+ = 2.0×
// Upah per jam = Gaji Pokok / 173
// ─────────────────────────────────────────────────────────────
function calcOvertimePay(basicSalary, overtimeHours) {
  if (!overtimeHours || overtimeHours <= 0) return 0;
  const hourlyRate = basicSalary / 173;
  let total = 0;
  for (let h = 1; h <= overtimeHours; h++) {
    total += h === 1 ? hourlyRate * 1.5 : hourlyRate * 2.0;
  }
  return Math.round(total);
}

// ─────────────────────────────────────────────────────────────
// MAIN: Kalkulasi Payslip Lengkap
// ─────────────────────────────────────────────────────────────
/**
 * @param {Object} employee   - Data master karyawan dari tabel employees
 * @param {Object} attendance - Rekap kehadiran bulan ini
 * @param {number} attendance.working_days   - Total hari kerja bulan ini
 * @param {number} attendance.present_days   - Hari Hadir (H)
 * @param {number} attendance.od_days        - Hari Overday (OD)
 * @param {number} attendance.off_days       - Hari OFF
 * @param {number} attendance.sick_days      - Hari Sakit
 * @param {number} attendance.total_ot_hours - Total jam lembur (OD)
 * @returns {Object} payslip - Objek lengkap slip gaji
 */
function calculatePayslip({ employee, attendance }) {
  const {
    basic_salary,
    ter_category     = 'A',
    meal_allowance   = 0,
    transport_allow  = 0,
    project_allow    = 0,
  } = employee;

  const {
    working_days,
    present_days,
    od_days,
    off_days,
    sick_days,
    total_ot_hours,
  } = attendance;

  // ── Prorating: gaji berdasarkan hari aktif (Hadir + OD) ──────
  const active_days     = present_days + od_days;
  const prorated_basic  = Math.round((basic_salary   / working_days) * active_days);
  const prorated_meal   = Math.round((meal_allowance  / working_days) * active_days);
  const prorated_trans  = Math.round((transport_allow / working_days) * active_days);
  // Tunjangan proyek biasanya flat (tidak dipro-rate), sesuai kebijakan
  const flat_project    = project_allow;

  // ── Lembur ───────────────────────────────────────────────────
  const overtime_pay    = calcOvertimePay(basic_salary, total_ot_hours);

  // ── Gaji Bruto ───────────────────────────────────────────────
  const gross_salary    = prorated_basic + prorated_meal + prorated_trans
                          + flat_project + overtime_pay;

  // ── BPJS Ketenagakerjaan (porsi karyawan) ────────────────────
  const jht_base        = basic_salary;                           // JHT dari gaji pokok
  const jp_base         = Math.min(basic_salary, BPJS.JP_MAX_BASE);
  const bpjstk_jht_emp  = Math.round(jht_base * BPJS.JHT_EMP);  // 2%
  const bpjstk_jp_emp   = Math.round(jp_base  * BPJS.JP_EMP);   // 1%

  // ── BPJS Kesehatan (porsi karyawan) ──────────────────────────
  const kes_base        = Math.min(basic_salary, BPJS.KES_MAX_BASE);
  const bpjskes_emp     = Math.round(kes_base * BPJS.KES_EMP);   // 1%

  // ── BPJS Perusahaan (untuk informasi) ────────────────────────
  const bpjstk_jht_emp2 = Math.round(jht_base * BPJS.JHT_EMP2);
  const bpjstk_jp_emp2  = Math.round(jp_base  * BPJS.JP_EMP2);
  const bpjskes_emp2    = Math.round(kes_base  * BPJS.KES_EMP2);

  // ── PPh 21 via TER (PP 58/2023) ──────────────────────────────
  const ter_rate        = getTerRate(ter_category, gross_salary);
  const pph21_amount    = Math.round(gross_salary * ter_rate);

  // ── Total Potongan & Net ──────────────────────────────────────
  const total_bpjs      = bpjstk_jht_emp + bpjstk_jp_emp + bpjskes_emp;
  const total_deductions = total_bpjs + pph21_amount;
  const net_salary       = gross_salary - total_deductions;

  return {
    // ── Rekap Kehadiran
    working_days, present_days, od_days, off_days, sick_days, total_ot_hours,

    // ── Komponen Pendapatan
    basic_salary:    prorated_basic,
    meal_allowance:  prorated_meal,
    transport_allow: prorated_trans,
    project_allow:   flat_project,
    overtime_pay,
    gross_salary,

    // ── Potongan Karyawan
    bpjstk_jht_emp,
    bpjstk_jp_emp,
    bpjskes_emp,
    ter_category,
    ter_rate,
    pph21_amount,
    total_deductions,

    // ── Informasi Tanggungan Perusahaan (tidak dipotong dari karyawan)
    employer_contribution: {
      bpjstk_jht: bpjstk_jht_emp2,
      bpjstk_jp:  bpjstk_jp_emp2,
      bpjskes:    bpjskes_emp2,
      total:      bpjstk_jht_emp2 + bpjstk_jp_emp2 + bpjskes_emp2,
    },

    // ── Gaji Bersih
    net_salary,
  };
}

// ─────────────────────────────────────────────────────────────
// BATCH: Proses seluruh karyawan dalam 1 payroll run
// ─────────────────────────────────────────────────────────────
async function runPayrollBatch({ payrollRunId, employees, attendanceMap, db }) {
  const results = [];
  let totalGross = 0, totalDed = 0, totalNet = 0;

  for (const emp of employees) {
    const attendance = attendanceMap[emp.id];
    if (!attendance) continue;

    const slip = calculatePayslip({ employee: emp, attendance });

    // Simpan ke DB
    await db.payslips.upsert({
      payroll_run_id: payrollRunId,
      employee_id:    emp.id,
      ...slip,
    });

    totalGross += slip.gross_salary;
    totalDed   += slip.total_deductions;
    totalNet   += slip.net_salary;
    results.push({ employee_id: emp.id, ...slip });
  }

  // Update summary di payroll_runs
  await db.payroll_runs.update(payrollRunId, {
    total_gross:      Math.round(totalGross),
    total_deductions: Math.round(totalDed),
    total_net:        Math.round(totalNet),
    total_employees:  results.length,
    status:           'calculated',
    calculated_at:    new Date().toISOString(),
  });

  return { results, summary: { totalGross, totalDed, totalNet } };
}

module.exports = { calculatePayslip, runPayrollBatch, getTerRate, calcOvertimePay };

// ─────────────────────────────────────────────────────────────
// CONTOH PENGGUNAAN
// ─────────────────────────────────────────────────────────────
/*
const { calculatePayslip } = require('./payroll-engine');

const result = calculatePayslip({
  employee: {
    nik:             'BSC-001',
    basic_salary:    4_500_000,
    meal_allowance:    600_000,
    transport_allow:   500_000,
    project_allow:   1_200_000,
    ter_category:    'A',        // TK/0
  },
  attendance: {
    working_days:   26,
    present_days:   22,
    od_days:         3,
    off_days:        1,
    sick_days:       0,
    total_ot_hours:  9,           // 3 hari OD × 3 jam/hari
  },
});

console.log('Net Salary:', result.net_salary.toLocaleString('id-ID'));
// → Net Salary: 6.xxx.xxx
*/
