use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareInfo {
    pub cpu_logical_cores: u32,
    pub cpu_physical_cores: u32,
    pub total_ram_bytes: u64,
    pub avail_ram_bytes: u64,
    pub ram_load_pct: u32,
    pub gpu_name: String,
    pub dedicated_vram_bytes: u64,
    pub shared_system_memory_bytes: u64,
    pub vram_usage_bytes: u64,
    pub vram_budget_bytes: u64,
    pub is_integrated_gpu: bool,
    pub is_software_renderer: bool,
    pub on_battery: bool,
    pub battery_pct: Option<u8>,
    pub temp_free_bytes: u64,
}

#[cfg(target_os = "windows")]
mod platform {
    use super::HardwareInfo;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{Interface, PCWSTR};
    use windows::Win32::Graphics::Dxgi::{
        CreateDXGIFactory1, IDXGIAdapter1, IDXGIAdapter3, IDXGIFactory1, DXGI_ADAPTER_DESC1,
        DXGI_ADAPTER_FLAG_SOFTWARE, DXGI_MEMORY_SEGMENT_GROUP_LOCAL,
        DXGI_QUERY_VIDEO_MEMORY_INFO,
    };
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    use windows::Win32::System::SystemInformation::{
        GetLogicalProcessorInformationEx, GlobalMemoryStatusEx, RelationProcessorCore,
        MEMORYSTATUSEX, SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX,
    };

    const INTEGRATED_VRAM_THRESHOLD_BYTES: u64 = 512 * 1024 * 1024;

    struct GpuTelemetry {
        gpu_name: String,
        dedicated_vram_bytes: u64,
        shared_system_memory_bytes: u64,
        vram_usage_bytes: u64,
        vram_budget_bytes: u64,
        is_integrated_gpu: bool,
        is_software_renderer: bool,
    }

    impl Default for GpuTelemetry {
        fn default() -> Self {
            Self {
                gpu_name: String::new(),
                dedicated_vram_bytes: 0,
                shared_system_memory_bytes: 0,
                vram_usage_bytes: 0,
                vram_budget_bytes: 0,
                is_integrated_gpu: false,
                is_software_renderer: false,
            }
        }
    }

    // PORTABILITY-AUDIT [Linux, macOS]: Replace Win32 GetLogicalProcessorInformationEx(RelationProcessorCore)
    // with Linux `/sys/devices/system/cpu/cpu*/topology/core_id` (or `lscpu` / `/proc/cpuinfo` physical core parsing)
    // and macOS `sysctlbyname("hw.physicalcpu")`.
    fn query_physical_cores(fallback_logical: u32) -> u32 {
        let mut return_len: u32 = 0;
        let _ = unsafe {
            GetLogicalProcessorInformationEx(RelationProcessorCore, None, &mut return_len)
        };
        if return_len == 0 {
            return fallback_logical;
        }

        // Allocate u64-backed buffer to guarantee proper alignment for SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX
        let mut buf = vec![0u64; (return_len as usize).div_ceil(8)];
        let ok = unsafe {
            GetLogicalProcessorInformationEx(
                RelationProcessorCore,
                Some(buf.as_mut_ptr() as *mut SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX),
                &mut return_len,
            )
        };
        if ok.is_err() {
            return fallback_logical;
        }

        let total = (return_len as usize).min(buf.len() * 8);
        let base = buf.as_ptr() as *const u8;
        let mut offset = 0usize;
        let mut physical_cores: u32 = 0;

        // Each variable-length record starts with Relationship (i32) + Size (u32) = 8 bytes
        while offset + 8 <= total {
            unsafe {
                let entry_ptr = base.add(offset) as *const SYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX;
                let relationship = std::ptr::addr_of!((*entry_ptr).Relationship).read_unaligned();
                let size = std::ptr::addr_of!((*entry_ptr).Size).read_unaligned() as usize;
                if size < 8 || offset + size > total {
                    break;
                }
                if relationship == RelationProcessorCore {
                    physical_cores = physical_cores.saturating_add(1);
                }
                offset += size;
            }
        }

        if physical_cores > 0 {
            physical_cores
        } else {
            fallback_logical
        }
    }

    // PORTABILITY-AUDIT [Linux, macOS]: Replace Win32 GlobalMemoryStatusEx with Linux `/proc/meminfo`
    // (or `sysinfo(2)`) and macOS `sysctlbyname("hw.memsize")` + `host_statistics64(HOST_VM_INFO64)`.
    fn query_memory_status() -> (u64, u64, u32) {
        let mut status = MEMORYSTATUSEX {
            dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        if unsafe { GlobalMemoryStatusEx(&mut status) }.is_ok() {
            (
                status.ullTotalPhys,
                status.ullAvailPhys,
                status.dwMemoryLoad,
            )
        } else {
            (0, 0, 0)
        }
    }

    // PORTABILITY-AUDIT [Linux, macOS]: Replace Win32 GetSystemPowerStatus with Linux
    // `/sys/class/power_supply/*` (UPower) and macOS IOKit `IOPSCopyPowerSourcesInfo`.
    fn query_power_status() -> (bool, Option<u8>) {
        let mut status = SYSTEM_POWER_STATUS::default();
        if unsafe { GetSystemPowerStatus(&mut status) }.is_ok() {
            let on_battery = status.ACLineStatus == 0;
            let has_battery = (status.BatteryFlag & 128) == 0;
            let battery_pct = if has_battery && status.BatteryLifePercent <= 100 {
                Some(status.BatteryLifePercent)
            } else {
                None
            };
            (on_battery, battery_pct)
        } else {
            (false, None)
        }
    }

    // PORTABILITY-AUDIT [Linux, macOS]: Replace Win32 GetDiskFreeSpaceExW with POSIX `statvfs(2)`.
    fn query_temp_free_bytes() -> u64 {
        let temp_dir = std::env::temp_dir();
        let wide: Vec<u16> = temp_dir
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut free_bytes_available: u64 = 0;
        if unsafe {
            GetDiskFreeSpaceExW(
                PCWSTR(wide.as_ptr()),
                Some(&mut free_bytes_available),
                None,
                None,
            )
        }
        .is_ok()
        {
            free_bytes_available
        } else {
            0
        }
    }

    fn extract_gpu_telemetry(
        adapter: &IDXGIAdapter1,
        desc: &DXGI_ADAPTER_DESC1,
        is_software_renderer: bool,
    ) -> GpuTelemetry {
        let end = desc
            .Description
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(desc.Description.len());
        let gpu_name = String::from_utf16_lossy(&desc.Description[..end])
            .trim()
            .to_string();

        let dedicated_vram_bytes = desc.DedicatedVideoMemory as u64;
        let shared_system_memory_bytes = desc.SharedSystemMemory as u64;
        let is_integrated_gpu = !is_software_renderer
            && dedicated_vram_bytes < INTEGRATED_VRAM_THRESHOLD_BYTES
            && shared_system_memory_bytes > 0;

        let mut vram_usage_bytes: u64 = 0;
        let mut vram_budget_bytes: u64 = 0;
        if let Ok(adapter3) = adapter.cast::<IDXGIAdapter3>() {
            let mut mem_info = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
            if unsafe {
                adapter3.QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &mut mem_info)
            }
            .is_ok()
            {
                vram_usage_bytes = mem_info.CurrentUsage;
                vram_budget_bytes = mem_info.Budget;
            }
        }

        GpuTelemetry {
            gpu_name,
            dedicated_vram_bytes,
            shared_system_memory_bytes,
            vram_usage_bytes,
            vram_budget_bytes,
            is_integrated_gpu,
            is_software_renderer,
        }
    }

    // PORTABILITY-AUDIT [Linux, macOS]: Replace Win32 DXGI adapter & VRAM budget queries with
    // Vulkan/OpenGL/DRM sysfs (`/sys/class/drm/card*/device/mem_info_vram_*`) on Linux and
    // Metal (`MTLDevice.recommendedMaxWorkingSetSize` / `hasUnifiedMemory`) on macOS.
    fn query_gpu_telemetry() -> GpuTelemetry {
        let factory: IDXGIFactory1 = match unsafe { CreateDXGIFactory1() } {
            Ok(f) => f,
            Err(_) => return GpuTelemetry::default(),
        };

        let mut fallback_software: Option<(IDXGIAdapter1, DXGI_ADAPTER_DESC1)> = None;
        let mut idx: u32 = 0;

        loop {
            let adapter = match unsafe { factory.EnumAdapters1(idx) } {
                Ok(a) => a,
                Err(_) => break,
            };
            idx = idx.saturating_add(1);

            let desc = match unsafe { adapter.GetDesc1() } {
                Ok(d) => d,
                Err(_) => continue,
            };

            let is_software = (desc.Flags & (DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32)) != 0;
            if !is_software {
                return extract_gpu_telemetry(&adapter, &desc, false);
            }

            if fallback_software.is_none() {
                fallback_software = Some((adapter, desc));
            }
        }

        if let Some((adapter, desc)) = fallback_software {
            extract_gpu_telemetry(&adapter, &desc, true)
        } else {
            GpuTelemetry::default()
        }
    }

    pub fn collect_hardware_info() -> HardwareInfo {
        let cpu_logical_cores = std::thread::available_parallelism()
            .map(|n| n.get() as u32)
            .unwrap_or(1);
        let cpu_physical_cores = query_physical_cores(cpu_logical_cores);
        let (total_ram_bytes, avail_ram_bytes, ram_load_pct) = query_memory_status();
        let gpu = query_gpu_telemetry();
        let (on_battery, battery_pct) = query_power_status();
        let temp_free_bytes = query_temp_free_bytes();

        HardwareInfo {
            cpu_logical_cores,
            cpu_physical_cores,
            total_ram_bytes,
            avail_ram_bytes,
            ram_load_pct,
            gpu_name: gpu.gpu_name,
            dedicated_vram_bytes: gpu.dedicated_vram_bytes,
            shared_system_memory_bytes: gpu.shared_system_memory_bytes,
            vram_usage_bytes: gpu.vram_usage_bytes,
            vram_budget_bytes: gpu.vram_budget_bytes,
            is_integrated_gpu: gpu.is_integrated_gpu,
            is_software_renderer: gpu.is_software_renderer,
            on_battery,
            battery_pct,
            temp_free_bytes,
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod platform {
    use super::HardwareInfo;

    pub fn collect_hardware_info() -> HardwareInfo {
        let cpu_logical_cores = std::thread::available_parallelism()
            .map(|n| n.get() as u32)
            .unwrap_or(1);
        HardwareInfo {
            cpu_logical_cores,
            cpu_physical_cores: cpu_logical_cores,
            total_ram_bytes: 0,
            avail_ram_bytes: 0,
            ram_load_pct: 0,
            gpu_name: String::new(),
            dedicated_vram_bytes: 0,
            shared_system_memory_bytes: 0,
            vram_usage_bytes: 0,
            vram_budget_bytes: 0,
            is_integrated_gpu: false,
            is_software_renderer: false,
            on_battery: false,
            battery_pct: None,
            temp_free_bytes: 0,
        }
    }
}

pub fn collect_hardware_info() -> HardwareInfo {
    platform::collect_hardware_info()
}

#[tauri::command]
pub fn desktop_get_hardware_info() -> HardwareInfo {
    collect_hardware_info()
}
