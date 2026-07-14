from __future__ import annotations

import json
import os
from pathlib import Path


def main() -> None:
    dxg_visible = Path("/dev/dxg").exists()
    dxcore_visible = Path("/usr/lib/libdxcore.so").is_file()
    rocm_visible = Path("/opt/rocm/lib/libamdhip64.so").is_file()
    if not dxg_visible:
        raise RuntimeError("/dev/dxg is unavailable; pass the WSL GPU device to Docker")
    if not dxcore_visible:
        raise RuntimeError("WSL libdxcore.so is unavailable inside the container")
    if not rocm_visible:
        raise RuntimeError("the host ROCm userspace is unavailable at /opt/rocm")

    import torch

    gpu_available = torch.cuda.is_available()
    result = {
        "dxgVisible": dxg_visible,
        "dxcoreVisible": dxcore_visible,
        "hsaEnableDxgDetection": os.getenv("HSA_ENABLE_DXG_DETECTION"),
        "rocmVisible": rocm_visible,
        "torchVersion": torch.__version__,
        "hipVersion": torch.version.hip,
        "gpuAvailable": gpu_available,
        "gpuCount": torch.cuda.device_count() if gpu_available else 0,
    }

    if torch.version.hip is None:
        raise RuntimeError("the installed PyTorch build does not include ROCm support")
    if not gpu_available:
        raise RuntimeError(
            "ROCm cannot access the WSL GPU; verify the Windows driver, /dev/dxg "
            "mapping, and the container ROCm/PyTorch versions"
        )

    device = torch.device("cuda:0")
    values = torch.ones(1024, device=device)
    total = (values * 2).sum().item()
    torch.cuda.synchronize(device)
    if total != 2048:
        raise RuntimeError(f"unexpected GPU computation result: {total}")

    result.update(
        {
            "device": torch.cuda.get_device_name(device),
            "computationResult": total,
            "status": "ready",
        }
    )
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()