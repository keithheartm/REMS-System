param(
    [string]$ListenAddress = "127.0.0.1"
)

Set-Location $PSScriptRoot

$credential = Import-Clixml "$env:LOCALAPPDATA\REMS\db-credentials.xml"

$env:REMS_DB_DSN = 'mysql:host=127.0.0.1;port=3306;dbname=rems_test_db;charset=utf8mb4'
$env:REMS_DB_USER = $credential.UserName
$env:REMS_DB_PASSWORD = $credential.GetNetworkCredential().Password

php -r "require 'modules/shared/backend/database.php'; echo remsDatabase()->query('SELECT DATABASE()')->fetchColumn(), PHP_EOL;"

if ($LASTEXITCODE -ne 0) {
    throw "Database connection failed."
}

# Email notification configuration

Remove-Item Env:REMS_MAIL_USER -ErrorAction SilentlyContinue
Remove-Item Env:REMS_MAIL_PASSWORD -ErrorAction SilentlyContinue
Remove-Item Env:REMS_MAIL_CA -ErrorAction SilentlyContinue

$mailPath = "$env:LOCALAPPDATA\REMS\mail-credentials.xml"
$mailDirectory = Split-Path $mailPath -Parent
$mailCA = "C:\laragon\etc\ssl\cacert.pem"
$mailUser = "petsuppliesrems@gmail.com"

$mailCredential = $null

try {
    if (-not (Test-Path $mailCA)) {
        throw "Email CA certificate not found."
    }

    # Load existing encrypted credentials.
    if (Test-Path $mailPath) {
        try {
            $saved = Import-Clixml $mailPath -ErrorAction Stop

            if ($saved -is [System.Management.Automation.PSCredential] -and
                $saved.UserName -eq $mailUser -and
                ($saved.GetNetworkCredential().Password -replace '\s', '').Length -eq 16) {

                $mailCredential = $saved
            }
        }
        catch {
            $mailCredential = $null
        }
    }

    # Request password only when no valid saved credential exists.
    if ($null -eq $mailCredential) {

        $entered = Get-Credential `
            -UserName $mailUser `
            -Message "One-time setup: Enter your 16-character Google App Password"

        if ($null -eq $entered) {
            throw "Email setup cancelled."
        }

        $appPassword = (
            $entered.GetNetworkCredential().Password -replace '\s', ''
        )

        if ($appPassword.Length -ne 16) {
            throw "Invalid App Password. Exactly 16 characters required."
        }

        $mailCredential = New-Object System.Management.Automation.PSCredential(
            $mailUser,
            (ConvertTo-SecureString $appPassword -AsPlainText -Force)
        )

        New-Item -ItemType Directory `
            -Path $mailDirectory -Force | Out-Null

        $mailCredential | Export-Clixml `
            -Path $mailPath -Force

        Remove-Variable appPassword -ErrorAction SilentlyContinue

        Write-Host "Encrypted email credentials saved." -ForegroundColor Green
    }

    $env:REMS_MAIL_USER = $mailCredential.UserName

    $env:REMS_MAIL_PASSWORD = (
        $mailCredential.GetNetworkCredential().Password -replace '\s', ''
    )

    $env:REMS_MAIL_CA = $mailCA

    Write-Host "REMS Email Service Configured" -ForegroundColor Green
    Write-Host "Automatic email authentication enabled." -ForegroundColor Green
}
catch {
    Remove-Item Env:REMS_MAIL_USER -ErrorAction SilentlyContinue
    Remove-Item Env:REMS_MAIL_PASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:REMS_MAIL_CA -ErrorAction SilentlyContinue

    Write-Warning "Email configuration unavailable."
    Write-Warning $_.Exception.Message
}

. (Join-Path $PSScriptRoot "services/notifications/load-sms-config.ps1")
php -S "${ListenAddress}:8081" router.php