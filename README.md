# PC Cleaner Pro - Phan mem don dep va toi uu may tinh Windows

Ung dung desktop Windows (Windows 10/11 64-bit) thiet ke theo tieu chuan an toan cao, giao dien song ngu Viet - Anh, khong quang cao, khong theo doi va mo khoa day du toan bo tinh nang cao cap.

## Tinh nang chinh

1. **Quet va don dep an toan (Safe Scan & Clean)**
   - Quet chi doc, khong bao gio xoa trong luc quet.
   - Phan nhom ro rang: He thong (File tam Windows, Windows Update cache, Delivery Optimization, Thumbnail cache, DirectX/GPU shader cache), Trinh duyet (Chrome, Edge, Coc Coc, Firefox, Brave - giu nguyen mat khau va dang nhap), Ung dung (Discord, Teams, Zalo, VS Code, Telegram), Nhat ky & bao loi (WER, Crash Dumps, CBS/DISM logs), va nhom **Can can nhac** (Thung rac, Downloads cu > 30 ngay, npm/pip cache - khong bao gio duoc chon san).
   - Lop bao ve cung (`isProtectedPath`) chan tuyet doi xoa nham thu muc he thong va du lieu ca nhan, bo qua symlink/junction.

2. **Hoan tac trong 7 ngay (7-Day Undo Quarantine)**
   - Moi file don dep duoc chuyen vao Khu cach ly (`%LOCALAPPDATA%\PCCleanerPro\quarantine\`) thay vi xoa mat ngay.
   - Xem lich su tung phien don, khoi phuc toan bo phien hoac tung file le ve dung vi tri cu chi voi 1 cu click.
   - Tu dong don sach file cach ly qua han (tuy chinh 3/7/14/30 ngay).

3. **Phan tich o dia & Ban do dung luong (Disk Analysis & Interactive Squarified Treemap)**
   - Quet toc do cao tat ca o dia, thu muc nguoi dung hoac thu muc bat ky.
   - Bieu do **Squarified Treemap** truc quan, bam thang vao tung o mau de di sau vao thu muc con, co nut Len mot cap va danh sach Top 50 file lon nhat.

4. **Tim file trung lap theo noi dung (Exact Content Duplicate Finder)**
   - Thuat toan 3 tang sieu toc: Nhom theo dung luong -> Bam SHA-256 cuc bo (64KB dau + 64KB cuoi) -> Bam SHA-256 toan bo file de xac minh trung khop tung byte.
   - Ho tro Chon tu dong (giu ban goc cu nhat) va dua ban thua vao khu cach ly 7 ngay.

5. **Go cai dat sach (Clean Uninstall & Leftover Scanner)**
   - Liet ke day du phan mem da cai tu Registry (64-bit, 32-bit, User), go bang trinh go chinh thuc va tu dong quet thu muc du thua con sot lai trong `AppData` / `ProgramData` / `InstallLocation`.

6. **Don Registry kem tu dong sao luu (.reg Auto-Backup)**
   - Quet 5 nhom an toan: MUI Cache cu, Shared DLL thieu, App Paths hong, muc Startup hong, muc Uninstall hong.
   - Bat buoc xuat file `.reg` sao luu tu dong truoc khi xoa bat ky khoa nao, khoi phuc 1 click ngay trong ung dung.

7. **Cap nhat phan mem va Driver (Software & Driver Updates)**
   - Quet va cap nhat 1 click phan mem qua Windows Package Manager (`winget`).
   - Quet ban cap nhat Driver chinh hang qua Windows Update COM API va mo nhanh Windows Update Optional Updates.

8. **Quan ly khoi dong (Startup Manager)**
   - Quan ly muc tu chay tu Registry Run (HKCU/HKLM/WOW6432Node) va thu muc Startup.
   - Bat/Tat an toan theo dung chuan `StartupApproved` cua Windows Task Manager, co the bat lai bat cu luc nao.

9. **Don tu dong theo lich & Khay he thong (Scheduled Cleaning & System Tray)**
   - Lap lich don tu dong hang ngay / hang tuan / hang thang tich hop Windows Task Scheduler (`schtasks`), chay nen khong lam phien va van ghi day du vao Khu cach ly 7 ngay.

## Huong dan cai dat va chay

```powershell
cd "F:\Dac Vu AI\pc-cleaner"
npm.cmd install
node node_modules\electron\install.js
npm.cmd start
```

Hoac nhap dup file `Chay_PC_Cleaner.bat` de mo nhanh ung dung.

## Dong goi thanh file cai dat .exe (Windows Installer / Portable)

```powershell
npm.cmd install electron-builder --save-dev
npm.cmd run build:win
```

File thanh pham (`.exe` Installer va Portable) se nam trong thu muc `dist/`.
