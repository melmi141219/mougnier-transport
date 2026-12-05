# MOUGNIER TRANSPORT - reserve C:\MT aux administrateurs, a SYSTEM et au compte Windows d'Eric (audit du 02/12/2026, F01).
# A lancer en administrateur (proteger-dossier.cmd le fait). Ne touche a aucune donnee, seulement aux droits du dossier.
$ErrorActionPreference = 'Stop'
$MonSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
icacls 'C:\MT' /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' "*${MonSid}:(OI)(CI)M" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Droits de C:\MT non poses (icacls, code $LASTEXITCODE)." }
icacls 'C:\MT'
Write-Host 'OK : C:\MT est reserve aux administrateurs, a SYSTEM et a ton compte.' -ForegroundColor Green
Start-Sleep -Seconds 5
