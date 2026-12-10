# Version & Compatibility

This document explains the compatibility between iNexBot controller RTL versions, SDK versions, protocol ports, helping you choose the right combination before development.

---

## RTL Version Comparison

> RTL-22.07 and RTL-24.03 are both **stable versions**. Both use the same port system. RTL-24.03 is the current mainstream shipping version with more features. Documentation for both versions is continuously maintained.

| Feature              | RTL-22.07                                                           | RTL-24.03                                                         |
| -------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Version Status       | Stable, critical bug fixes only                                     | Stable, bug fixes + key feature merges                            |
| Shipment             | Large installed base                                                | **Current mainstream version**                                    |
| Communication Format | TLV frame (JSON payload)                                            | TLV frame (JSON payload)                                          |
| System Features      | Motion control, status, process, job files                          | All RTL-22.07 + system config, safety params, collaborative robot |
| Process Support      | Palletizing, grinding, welding, spraying, laser, stamping, conveyor | Same as RTL-22.07, updated interfaces                             |
| Program Management   | Job file CRUD                                                       | Instruction-level CRUD + remote program start                     |
| Recommended Use      | Existing RTL-22.07 device maintenance                               | New projects, advanced features                                   |

> Later versions (e.g. 2501) are not yet stable and SDK documentation is not available.

### Port System

Both versions use the same ports:

| Port | Protocol                 | Purpose                                           | User                                |
| ---- | ------------------------ | ------------------------------------------------- | ----------------------------------- |
| 5000 | TCP                      | **File transfer** (upload/download/backup)        | Tools, HTTP clients                 |
| 6000 | TLV frame (JSON payload) | **Command communication** (usually teach pendant) | JSON protocol users (teach pendant) |
| 6001 | TLV frame (JSON payload) | **Command communication** (usually host computer) | C++/C#/Python SDK                   |
| 7000 | TCP                      | **Host computer service function port**           | Host computer, tools                |

> 💡 **SDK Users**: Always use **port 6001**, no manual switching needed.

### Migration Notes

When migrating from RTL-22.07 to RTL-24.03:
1. Some command words have changed — see [RTL-24.03 docs](./05.JSON-Protocol/02.RTL-24.03/)
2. SDK users need no changes — continue using port 6001
3. New features added — system config, safety parameters, collaborative robot support

---

## SDK Packages and RTL Version Mapping

| Package       | RTL       | Version | Content                                                                                        |
| ------------- | --------- | ------- | ---------------------------------------------------------------------------------------------- |
| C++ SDK       | RTL-24.03 | v2.0.4  | Headers + libraries (`Windows-MSVC2017-x64` / `Windows-MinGW64` / `Linux-gcc9-x64`) + examples |
| C# SDK        | RTL-24.03 | v2.0.4  | Interface sources + `nrc_host.dll` + examples                                                  |
| Python SDK    | RTL-24.03 | v2.0.4  | `nrc_host.pyd` (Win / Python 3.10 / x64) or `_nrc_host.so` (Linux / Python 3.8)                |
| JSON protocol | RTL-24.03 | —       | 5000 files / 6001 host computer / 6000 teach pendant / 7000 host service                       |

> Version source: `04-Host-Computer/<language>/RTL-24.03 (current)/02-Libraries/<platform>/version-info.txt` in the resource repository, kept in sync with [SDK Downloads](./12.Downloads.md).
> RTL-22.07 is an earlier stable version (large installed base, critical bug fixes only, no new features); SDK documentation for RTL-25.01 is not open yet.

---

## Controller Model × Supported RTL Versions

> This table answers one question only: **which RTL firmware versions are adapted for a given model**. SDK support (C++ / C# / Python) and JSON protocol scope are **not** covered here — `[TBC]`, pending R&D confirmation.

**Controllers**

| Controller  | 24.03    | 25.01 | dev |
| ----------- | -------- | ----- | --- |
| C1102       | 24.03.0  | Yes   | Yes |
| C1103       | 24.03.43 | Yes   | Yes |
| C1200       | 24.03.0  | Yes   | Yes |
| C1201       | 24.03.0  | Yes   | Yes |
| C2200-A01   | 24.03.10 | Yes   | Yes |
| C2200-A02   | 24.03.10 | Yes   | Yes |
| C2300       | —        | Yes   | Yes |
| C2301-A01   | —        | Yes   | Yes |
| C2301-A02   | —        | Yes   | Yes |
| X01 (X64)   | 24.03.02 | Yes   | Yes |
| X01 (ARM)   | —        | Yes   | Yes |
| X02 (X64)   | 24.03.14 | Yes   | Yes |
| X02 (ARM)   | 24.03.36 | Yes   | Yes |
| T01 cabinet | 24.03.0  | —     | Yes |

> How to read: `Yes` = the model is adapted to that RTL major version; an explicit version number is the **first adapted patch version**. `—` = that version is not available for this model. `[TBC]` = the source table is blank here, so "not adapted" and "not yet confirmed" cannot be distinguished.

**Teach pendants**

| Pendant | 24.03    | 25.01 | dev |
| ------- | -------- | ----- | --- |
| T30     | Yes      | Yes   | Yes |
| T30-A01 | 24.03.10 | Yes   | Yes |
| T40     | 24.03.44 | Yes   | Yes |

---

## Three-Step Version Check

A version mismatch is the first suspect behind "it compiles but fails at runtime". Confirm these three before starting:

| Step | What to check          | How to check                                                                                                                                                            |
| ---- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Controller RTL version | Check the controller version on the teach pendant's system information page (menu path `[TBC]`; follow your controller version)                                         |
| 2    | SDK package version    | Read `02-Libraries/<platform>/version-info.txt` inside the package, or call `get_library_version()` (returns `std::string`, **no connection to the controller needed**) |
| 3    | Language runtime       | C++: MinGW or MSVC (different ABIs); Python: exact minor version and bitness (3.10 x64 ≠ 3.11 x64)                                                                      |

> If any one of the three does not line up, fix the version problem first — otherwise your debugging will keep heading the wrong way.

### Typical Symptoms of a Version Mismatch

| Symptom                                            | Most likely cause                                                                                                    |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Compiles, but the linker cannot find symbols       | Library and compiler ABI mismatch (MinGW library in an MSVC project, or 32/64-bit mixed)                             |
| Crashes immediately at startup, no exception       | Header and library taken from different packages (only one half was updated)                                         |
| `import nrc_interface` raises `ImportError`        | `pyd` does not match the Python version/bitness                                                                      |
| Compiles, but calls always fail or get no response | Library and controller firmware major versions do not match (e.g. old library against new firmware)                  |
| The pendant works, the SDK cannot connect          | Wrong port/handle (host computer uses 6001, servoJ uses 7000), or host-side service is not enabled on the controller |

### Upgrade / Downgrade Checklist

> This is a generic field procedure; menus and export paths differ between controller versions — **review it against your version before executing** (`[TBC]`).

1. Record the current combination: controller RTL version, SDK package version, compiler/Python version.
2. Back up job files, points, IO configuration and system parameters; confirm the backup can be exported and imported again.
3. Confirm the SDK package and toolchain of the target version (MinGW / MSVC libraries are not interchangeable — you cannot just swap the DLL).
4. After upgrading, run a minimal loop once: connect → read status → power on (state 3) → single move → power off.
5. Downgrading across major versions usually brings incompatible configuration; reconfigure instead of simply rolling back.

---

## Library and Headers Must Come from the Same Package

- **Swapping only the library, not the headers** (or the other way round) is the classic "compiles fine, crashes at runtime": struct layout or function signatures changed while the other half stayed behind.
- There is exactly one source of truth for the version: `<language>/RTL-xx/02-Libraries/<platform>/version-info.txt` inside the package; `get_library_version()` reports the library **actually loaded at runtime**, so you can verify "is this really the package I think it is".
- An interface declared in the header but missing from the library is not implemented in this build — do not assume it works because the docs list it (which interfaces fall into this case must be checked against the package's headers and exported symbols, `[TBC]`).

## SDK Compiler/Runtime Compatibility

### C++ SDK

| Platform | Compiler         | ABI       | Architecture | Configuration   |
| -------- | ---------------- | --------- | ------------ | --------------- |
| Windows  | MinGW (GCC 8.3+) | MinGW ABI | x64          | Release / Debug |
| Windows  | MSVC (VS 2019+)  | MSVC ABI  | x64          | Release / Debug |
| Linux    | GCC 8.3+         | GCC ABI   | x64 / ARM64  | Release         |

> MinGW and MSVC libraries **cannot be mixed**. Download the SDK matching your compiler.

### C# SDK

| Platform | .NET Version | Architecture | Native Library            |
| -------- | ------------ | ------------ | ------------------------- |
| Windows  | .NET 8.0     | x64          | Depends on `nrc_host.dll` |

### Python SDK

| Platform | Python Version | Architecture | Native Library             |
| -------- | -------------- | ------------ | -------------------------- |
| Windows  | Contact R&D    | x64          | SDK bundled native library |
| Linux    | Contact R&D    | x64          | `_nrc_host.so`             |

---

## Related Pages

- [SDK Downloads](./12.Downloads.md) — Download SDK packages
- [Getting Started](./02.Getting-Started.md) — Choose development method
- [FAQ](./11.FAQ.md) — Troubleshooting guide
