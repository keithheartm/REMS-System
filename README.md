# PawREM

**A Web-Based Pet Shop Operations and Services Management System for REM's Pet Supplies and Accessories Shop**

## Project Overview

PawREM is a web-based management system designed to support the daily operations of REM's Pet Supplies and Accessories Shop.

The system integrates inventory, sales, product reservations, grooming appointments, pet hotel bookings, customer accounts, and role-based management into a single platform.

## System Features

- User Authentication and Account Security
- Role-Based Access Control
- Super Admin and Administrator Management
- Staff Account and Responsibility Management
- Customer Accounts and Pet Profiles
- Products, Categories, and Inventory Management
- Product Expiration Monitoring
- Product Reservation and In-Store Pickup
- Grooming Appointment Management
- Pet Hotel Booking and Cage Management
- Payment Verification and Cancellation Workflows
- Customer Notifications
- Point of Sale (POS)
- Sales and Transaction History
- Reports and Dashboard
- Audit Logs
- System Maintenance Management

Payment simulations and local testing workflows are intended for demonstration and must not be treated as live payment processing.

## User Roles

| Role | Responsibility |
| --- | --- |
| Super Admin | Account administration, audit logs, and system maintenance |
| Administrator | Shop management, staff accounts, inventory, and reports |
| Cashier | POS, sales, pickup reservations, and payment verification |
| Inventory Staff | Product inventory, stock levels, and restocking |
| Booking Staff | Grooming and pet hotel booking operations |
| Customer | Account management, pet profiles, products, and reservations |

## Technologies Used

- HTML, CSS, JavaScript
- PHP and PHP Data Objects (PDO)
- MySQL
- Composer
- PowerShell
- Laragon
- HeidiSQL
- Visual Studio Code
- Git and GitHub

## System Requirements

- Windows
- Laragon
- PHP 8.5.11 (tested version)
- PHP PDO MySQL extension
- MySQL 8.0
- Composer
- HeidiSQL or phpMyAdmin
- Windows PowerShell
- Modern web browser

## Installation and Setup

### 1. Obtain the source code

Extract the submitted PawREM_Source_Code.zip into:

```text
C:\laragon\www\
```

The expected project directory is:

```text
C:\laragon\www\PawREM
```

Alternatively, clone the repository:

```powershell
cd C:\laragon\www

git clone --branch refactor/role-based-structure https://github.com/keithheartm/REMS-System.git PawREM
```

Use a fresh project directory to avoid overwriting an existing installation.

### 2. Install PHP dependencies

Open PowerShell inside the project directory:

```powershell
cd C:\laragon\www\PawREM

composer install
```

Composer installs the dependencies using composer.json and composer.lock.

### 3. Import the MySQL database

Start MySQL through Laragon.

Open HeidiSQL or phpMyAdmin using a local MySQL administrator account.

For the academic demonstration, import the separately supplied:

```text
PawREM_Database.sql
```

For a fresh installation without the supplied demonstration database, use the repository's database/database.sql starter file.

Do not import either file over an existing working database without a backup.

Database configuration:

| Setting | Value |
| --- | --- |
| Database | rems_test_db |
| Host | 127.0.0.1 |
| Port | 3306 |
| Character set | utf8mb4 |

The demonstration database is distributed separately from the GitHub repository.

### 4. Configure the MySQL application account

Create a dedicated local MySQL account named rems_user with SELECT, INSERT, UPDATE, and DELETE permissions on rems_test_db.

Choose a secure password for this local database account.

Save the credentials using PowerShell:

```powershell
New-Item -ItemType Directory -Path "$env:LOCALAPPDATA\REMS" -Force

Get-Credential -UserName "rems_user" -Message "Enter MySQL password" | Export-Clixml "$env:LOCALAPPDATA\REMS\db-credentials.xml"
```

This configuration must be completed separately for each Windows user and computer.

Database credentials must not be committed to GitHub.

### 5. Configure the Super Admin

For a new installation, run:

```powershell
php setup-super-admin.php superadmin
```

The command generates a Super Admin username and password.

Securely save the generated password before closing the terminal.

The setup script stores a password hash in a protected local credentials file.

It prevents an existing Super Admin configuration from being overwritten.

Do not run this command to replace an existing Super Admin.

### 6. Start PawREM

Ensure MySQL is running through Laragon.

From the project directory, execute:

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\start.ps1
```

Open the following URL:

http://127.0.0.1:8081/

Keep the PowerShell server window open while using the system.

### 7. Access the system

Sign in using the generated Super Admin credentials or an authorized demonstration account.

The Super Admin can manage administrator accounts.

Administrators can manage staff accounts according to their designated responsibilities.

New administrator workspaces are isolated from existing shop data.

To inspect existing demonstration records, use an authorized demonstration account associated with those records.

Demonstration login credentials must be supplied separately and must not include personal passwords.

Email and SMS integrations may require separate local service configuration.

## Database Architecture

PawREM uses a hybrid MySQL database architecture.

The PHP backend stores application state in the rems_state table.

MySQL triggers and a synchronization stored procedure populate structured relational tables for querying and reporting.

The synchronization direction is from rems_state to the relational tables.

For additional database architecture information, refer to [Database Documentation](database/DATABASE.md).

## Project Structure

| Location | Purpose |
| --- | --- |
| assets/ | Stylesheets, JavaScript, images, and frontend resources |
| database/ | Database schema, documentation, and database tasks |
| modules/ | Role-based application modules |
| services/ | Notification and supporting services |
| docs/ | Project documentation |
| index.php | Main application entry point |
| setup-super-admin.php | CLI-only Super Admin initialization |
| start.ps1 | Automated local system startup |
| composer.json | PHP dependency configuration |
| composer.lock | Locked dependency versions |

For more details, see [Folder Structure](docs/FOLDER-STRUCTURE.md).

## Security and Data Privacy

- Database credentials are stored separately from source code.
- Local credential files are excluded from Git version control.
- Super Admin passwords are generated locally and stored as password hashes.
- System access is controlled by role-based authorization.
- Private database backups and confidential records must not be published.
- Local payment simulations are for testing and demonstration only.

## Shared System Access

Each local installation has its own database instance.

Cloning the repository does not automatically synchronize records between computers.

For shared live access, users must connect to a properly configured centralized application server and database.

## Project Status

Academic project submission version.

## Institution

Divine Word College of Calapan, Inc.

School of Information and Technology

## Academic Year

2026-2027

## Repository

https://github.com/keithheartm/REMS-System

Branch: refactor/role-based-structure