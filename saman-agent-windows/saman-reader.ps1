<#
.SYNOPSIS
  Read-Only Saman Accounting (.sda) Jet/Access Reader for Gatan ERP.
.DESCRIPTION
  - Strictly opens `.sda` in READ-ONLY mode (`Mode=Read`).
  - NEVER modifies, renames, copies, unlocks, or writes to the `.sda` file.
  - Strictly reads ONLY whitelisted business columns from:
      sanad, radif, Inventory, tafsili, Units
  - NEVER runs SELECT * and NEVER reads Saman users, passwords, or settings tables.
  - Detects installed Jet/ACE OLEDB driver and checks 32-bit vs 64-bit compatibility.
  - Filters radif for purchases (Gorooh=2, Kol=112/114) and expenses (Gorooh=12),
    and loads sibling supplier lines (Gorooh=6 with identical radif.Code) plus tafsili names/codes.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$SdaPath,

  [ValidateSet('test', 'export', 'export-ledger', 'export-ledger-category')]
  [string]$Mode = 'test',

  [string]$LastRadifSerial = '',

  [int]$MaxRadifRows = 800,

  [string]$PreferredProvider = 'auto',

  [string]$SyncStartDate = '',

  [string]$SyncEndDate = '',

  [string]$CategoryFilterFile = '',

  [switch]$IncludeReferenceTables,

  [switch]$OnlyReferenceTables
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Write-JsonResult($obj) {
  $obj | ConvertTo-Json -Depth 8 -Compress
}

function Get-ProcessBitness {
  if ([Environment]::Is64BitProcess) { return '64-bit' } else { return '32-bit' }
}

function Get-AvailableOleDbProviders {
  $providers = @()
  try {
    $enumerator = New-Object System.Data.OleDb.OleDbEnumerator
    $table = $enumerator.GetElements()
    foreach ($row in $table.Rows) {
      $name = [string]$row['SOURCES_NAME']
      if ($name -match 'Microsoft\.ACE\.OLEDB\.(12|16)\.0' -or $name -eq 'Microsoft.Jet.OLEDB.4.0') {
        if ($providers -notcontains $name) {
          $providers += $name
        }
      }
    }
  } catch {
    # Fallback probe order handled below
  }
  return $providers
}

function Resolve-CandidateProviders([string]$preferred) {
  $detected = Get-AvailableOleDbProviders
  if ($preferred -and $preferred -ne 'auto') {
    return @($preferred)
  }
  $order = @('Microsoft.ACE.OLEDB.16.0', 'Microsoft.ACE.OLEDB.12.0', 'Microsoft.Jet.OLEDB.4.0')
  $result = @()
  foreach ($p in $order) {
    if ($detected -contains $p) { $result += $p }
  }
  if ($result.Count -eq 0) {
    if ([Environment]::Is64BitProcess) {
      return @('Microsoft.ACE.OLEDB.16.0', 'Microsoft.ACE.OLEDB.12.0')
    } else {
      return @('Microsoft.ACE.OLEDB.12.0', 'Microsoft.ACE.OLEDB.16.0', 'Microsoft.Jet.OLEDB.4.0')
    }
  }
  return $result
}

function Normalize-IdentKey([string]$name) {
  if (-not $name) { return '' }
  return $name.Trim().Replace([char]0x064A, [char]0x06CC).Replace([char]0x0643, [char]0x06A9).ToLowerInvariant()
}

function Convert-ToAsciiDigits([string]$val) {
  if (-not $val) { return '' }
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $val.ToCharArray()) {
    $code = [int]$ch
    if ($code -ge 0x06F0 -and $code -le 0x06F9) {
      [void]$sb.Append([char](48 + ($code - 0x06F0)))
    } elseif ($code -ge 0x0660 -and $code -le 0x0669) {
      [void]$sb.Append([char](48 + ($code - 0x0660)))
    } else {
      [void]$sb.Append($ch)
    }
  }
  return $sb.ToString().Trim()
}

function Parse-JalaliDigits8([string]$raw) {
  $s = Convert-ToAsciiDigits $raw
  if (-not $s) { return '' }
  if ($s -match '^(1[34]\d{2})[/\-](\d{1,2})[/\-](\d{1,2})(?:[T\s].*)?$') {
    $y = $Matches[1]
    $m = $Matches[2].PadLeft(2, '0')
    $d = $Matches[3].PadLeft(2, '0')
    return "$y$m$d"
  }
  if ($s -match '^(\d{1,2})[/\-](\d{1,2})[/\-](1[34]\d{2})(?:[T\s].*)?$') {
    $d = $Matches[1].PadLeft(2, '0')
    $m = $Matches[2].PadLeft(2, '0')
    $y = $Matches[3]
    return "$y$m$d"
  }
  $digits = ($s -replace '[^0-9]', '')
  if ($digits -match '^(1[34]\d{6})$') {
    return $digits
  }
  return ''
}

$script:ActualTableNames = @{}
$script:TableColMetaCache = @{}

function Resolve-ActualTableName([System.Data.OleDb.OleDbConnection]$conn, [string]$tableName) {
  $key = Normalize-IdentKey $tableName
  if ($script:ActualTableNames.ContainsKey($key)) {
    return $script:ActualTableNames[$key]
  }
  try {
    $tblSchema = $conn.GetOleDbSchemaTable([System.Data.OleDb.OleDbSchemaGuid]::Tables, @($null, $null, $null, 'TABLE'))
    foreach ($row in $tblSchema.Rows) {
      $actual = [string]$row['TABLE_NAME']
      $actualKey = Normalize-IdentKey $actual
      if (-not $script:ActualTableNames.ContainsKey($actualKey)) {
        $script:ActualTableNames[$actualKey] = $actual
      }
    }
  } catch {
    # Fallback to requested table name
  }
  if ($script:ActualTableNames.ContainsKey($key)) {
    return $script:ActualTableNames[$key]
  }
  return $tableName
}

function Get-TableColumnMeta([System.Data.OleDb.OleDbConnection]$conn, [string]$tableName) {
  $resolvedTable = Resolve-ActualTableName $conn $tableName
  $cacheKey = Normalize-IdentKey $resolvedTable
  if ($script:TableColMetaCache.ContainsKey($cacheKey)) {
    return $script:TableColMetaCache[$cacheKey]
  }
  $meta = @{}
  try {
    $schema = $conn.GetOleDbSchemaTable([System.Data.OleDb.OleDbSchemaGuid]::Columns, @($null, $null, $resolvedTable, $null))
    foreach ($row in $schema.Rows) {
      $colName = [string]$row['COLUMN_NAME']
      $dt = 0
      try { $dt = [int]$row['DATA_TYPE'] } catch { $dt = 0 }
      $isText = ($dt -in @(129, 130, 200, 201, 202, 203))
      $isBinary = ($dt -in @(128, 204, 205))
      $normKey = Normalize-IdentKey $colName
      if (-not $meta.ContainsKey($normKey)) {
        $meta[$normKey] = @{
          actualName = $colName
          dataType = $dt
          isText = $isText
          isBinary = $isBinary
        }
      }
    }
  } catch {
    # ignore
  }
  $script:TableColMetaCache[$cacheKey] = $meta
  return $meta
}

function Get-TableColumns([System.Data.OleDb.OleDbConnection]$conn, [string]$tableName) {
  $meta = Get-TableColumnMeta $conn $tableName
  $cols = @()
  foreach ($v in $meta.Values) {
    if (-not $v.isBinary) {
      $cols += [string]$v.actualName
    }
  }
  return $cols
}

function Escape-AccessIdent([string]$name) {
  return '[' + ($name -replace '\]', ']]') + ']'
}

function Format-SqlLiteral([bool]$isText, [string]$val) {
  if ($isText) {
    return "'" + ($val -replace "'", "''") + "'"
  }
  if ($val -match '^-?\d+(\.\d+)?$') {
    return $val
  }
  return "'" + ($val -replace "'", "''") + "'"
}

function Get-ActualColInfo([System.Data.OleDb.OleDbConnection]$conn, [string]$tableName, [string]$logicalCol) {
  $meta = Get-TableColumnMeta $conn $tableName
  $k = Normalize-IdentKey $logicalCol
  if ($meta.ContainsKey($k)) {
    return $meta[$k]
  }
  return $null
}

function Build-WhitelistedSelect([System.Data.OleDb.OleDbConnection]$conn, [string]$tableName, [string[]]$allowedCols, [string]$whereClause = '', [string]$orderBy = '', [int]$topN = 0) {
  $resolvedTable = Resolve-ActualTableName $conn $tableName
  $meta = Get-TableColumnMeta $conn $resolvedTable
  if ($meta.Count -eq 0) {
    return $null
  }
  $selected = @()
  $seenSelected = @{}
  foreach ($wanted in $allowedCols) {
    $key = Normalize-IdentKey $wanted
    if ($meta.ContainsKey($key)) {
      $actualName = [string]$meta[$key].actualName
      if (-not $seenSelected.ContainsKey($actualName)) {
        $selected += (Escape-AccessIdent $actualName)
        $seenSelected[$actualName] = $true
      }
    }
  }
  if ($selected.Count -eq 0) {
    return $null
  }
  $topSql = if ($topN -gt 0) { "TOP $topN " } else { '' }
  $sql = "SELECT $topSql" + ($selected -join ', ') + ' FROM ' + (Escape-AccessIdent $resolvedTable)
  if ($whereClause) { $sql += " WHERE $whereClause" }
  if ($orderBy) { $sql += " ORDER BY $orderBy" }
  return $sql
}

function Read-QueryRows([System.Data.OleDb.OleDbConnection]$conn, [string]$sql) {
  $cmd = $conn.CreateCommand()
  $cmd.CommandText = $sql
  $cmd.CommandTimeout = 90
  $reader = $cmd.ExecuteReader()
  $rows = New-Object 'System.Collections.Generic.List[object]'
  try {
    $fieldCount = $reader.FieldCount
    while ($reader.Read()) {
      $item = [ordered]@{}
      for ($i = 0; $i -lt $fieldCount; $i++) {
        $colName = $reader.GetName($i)
        $val = $reader.GetValue($i)
        if ($val -is [System.DBNull]) {
          $item[$colName] = $null
        } elseif ($val -is [byte[]]) {
          $item[$colName] = $null
        } elseif ($val -is [DateTime]) {
          $item[$colName] = $val.ToString('yyyy-MM-ddTHH:mm:ss')
        } else {
          $item[$colName] = $val
        }
      }
      $rows.Add($item)
    }
  } finally {
    $reader.Close()
  }
  return $rows.ToArray()
}

function Read-ScalarCount([System.Data.OleDb.OleDbConnection]$conn, [string]$tableName, [string]$whereClause) {
  try {
    $resolvedTable = Resolve-ActualTableName $conn $tableName
    $sql = 'SELECT COUNT(*) FROM ' + (Escape-AccessIdent $resolvedTable)
    if ($whereClause) { $sql += " WHERE $whereClause" }
    $cmd = $conn.CreateCommand()
    $cmd.CommandText = $sql
    $cmd.CommandTimeout = 20
    $val = $cmd.ExecuteScalar()
    if ($null -eq $val -or $val -is [System.DBNull]) { return 0 }
    return [int]$val
  } catch {
    return -1
  }
}

function Pick-RowValue($row, [string[]]$candidates) {
  $lookup = @{}
  foreach ($k in $row.Keys) {
    $nk = Normalize-IdentKey ([string]$k)
    if (-not $lookup.ContainsKey($nk)) {
      $lookup[$nk] = $row[$k]
    }
  }
  foreach ($c in $candidates) {
    $ck = Normalize-IdentKey $c
    if ($lookup.ContainsKey($ck) -and $null -ne $lookup[$ck]) {
      return $lookup[$ck]
    }
  }
  return $null
}

function Normalize-SanadRow($r) {
  return [ordered]@{
    Code      = Pick-RowValue $r @('Code')
    number    = Pick-RowValue $r @('number')
    temporary = Pick-RowValue $r @('temporary')
    ref       = Pick-RowValue $r @('ref')
    flags     = Pick-RowValue $r @('flags')
    ref2      = Pick-RowValue $r @('ref2')
    ref3      = Pick-RowValue $r @('ref3')
  }
}

function Normalize-RadifRow($r) {
  return [ordered]@{
    Serial = Pick-RowValue $r @('Serial')
    Code   = Pick-RowValue $r @('Code')
    Gorooh = Pick-RowValue $r @('Gorooh')
    Kol    = Pick-RowValue $r @('Kol')
    Moin   = Pick-RowValue $r @('Moin')
    Id     = Pick-RowValue $r @('Id')
    Sum    = Pick-RowValue $r @('Sum')
    Date   = Pick-RowValue $r @('Date')
    Sharh  = Pick-RowValue $r @('Sharh')
    Rate   = Pick-RowValue $r @('Rate')
    Count  = Pick-RowValue $r @('Count')
    Rtype  = Pick-RowValue $r @('Rtype')
    Unit   = Pick-RowValue $r @('Unit')
    Anbar  = Pick-RowValue $r @('Anbar')
    Link   = Pick-RowValue $r @('Link')
    Cref   = Pick-RowValue $r @('Cref')
    Cpre   = Pick-RowValue $r @('Cpre')
    Cnext  = Pick-RowValue $r @('Cnext')
    Count1 = Pick-RowValue $r @('Count1')
    Unit1  = Pick-RowValue $r @('Unit1')
    T2     = Pick-RowValue $r @('T2')
    T3     = Pick-RowValue $r @('T3')
    Sum2   = Pick-RowValue $r @('Sum2')
  }
}

function Normalize-InventoryRow($r) {
  return [ordered]@{
    Code      = Pick-RowValue $r @('Code')
    buyPrice  = Pick-RowValue $r @('قیمت_خرید', 'قيمت_خريد')
    fee       = Pick-RowValue $r @('فی', 'في')
    lastFee   = Pick-RowValue $r @('آخرین_فی', 'آخرين_في')
    unit      = Pick-RowValue $r @('واحد')
    unit2     = Pick-RowValue $r @('واحد2')
    netWeight = Pick-RowValue $r @('وزن خالص')
    foroosh   = Pick-RowValue $r @('Foroosh')
    shomaresh = Pick-RowValue $r @('شمارش')
  }
}

function Normalize-UnitRow($r) {
  return [ordered]@{
    type  = Pick-RowValue $r @('type')
    Title = Pick-RowValue $r @('Title')
    value = Pick-RowValue $r @('value')
  }
}

function Normalize-KolRow($r) {
  return [ordered]@{
    code   = Pick-RowValue $r @('Code', 'Kol', 'code', 'kol', 'id', 'ID', 'کد', 'کل')
    gorooh = Pick-RowValue $r @('Gorooh', 'gorooh', 'Group', 'گروه')
    name   = Pick-RowValue $r @('Name', 'name', 'Title', 'title', 'Sharh', 'sharh', 'نام', 'عنوان', 'شرح')
  }
}

function Normalize-MoinRow($r) {
  return [ordered]@{
    kol    = Pick-RowValue $r @('Kol', 'kol', 'KolCode', 'کل', 'کد کل')
    code   = Pick-RowValue $r @('Code', 'Moin', 'code', 'moin', 'MoinCode', 'کد', 'معین', 'کد معین')
    gorooh = Pick-RowValue $r @('Gorooh', 'gorooh', 'Group', 'گروه')
    name   = Pick-RowValue $r @('Name', 'name', 'Title', 'title', 'Sharh', 'sharh', 'نام', 'عنوان', 'شرح')
  }
}

function Normalize-TafsiliLedgerRow($r) {
  return [ordered]@{
    id     = Pick-RowValue $r @('id', 'ID', 'Id', 'TafsiliId', 'Tafsili_Id')
    code   = Pick-RowValue $r @('code', 'Code', 'TafsiliCode', 'CodeTafsili', 'Tafsili', 'TCode', 'C_Tafsili', 'کد', 'کد تفصیلی', 'تفصیلی')
    name   = Pick-RowValue $r @('name', 'Name', 'Title', 'title', 'Sharh', 'sharh', 'TafsiliName', 'نام', 'عنوان', 'شرح')
    kol    = Pick-RowValue $r @('Kol', 'kol', 'KolCode', 'KolId', 'C_Kol', 'کل', 'کد کل')
    moin   = Pick-RowValue $r @('Moin', 'moin', 'MoinCode', 'MoinId', 'C_Moin', 'معین', 'کد معین')
    gorooh = Pick-RowValue $r @('Gorooh', 'gorooh', 'GoroohCode', 'GoroohId', 'Group', 'گروه')
  }
}

function Normalize-PersonelRow($r) {
  $fn = [string](Pick-RowValue $r @('FName', 'FirstName', 'Fname', 'نام'))
  $ln = [string](Pick-RowValue $r @('LName', 'LastName', 'Lname', 'Family', 'نام خانوادگی'))
  $full = [string](Pick-RowValue $r @('FullName', 'Name', 'name', 'Title', 'نام و نام خانوادگی'))
  if (-not $full.Trim()) {
    $full = ($fn.Trim() + ' ' + $ln.Trim()).Trim()
  }
  return [ordered]@{
    id            = Pick-RowValue $r @('id', 'ID', 'Id', 'Code', 'code', 'PerCode', 'PersonCode', 'PersonalCode', 'کد', 'کد پرسنلی')
    code          = Pick-RowValue $r @('Code', 'code', 'PerCode', 'PersonCode', 'PersonalCode', 'کد', 'کد پرسنلی')
    fullName      = $full
    firstName     = $fn
    lastName      = $ln
    nationalCode  = Pick-RowValue $r @('NationalCode', 'CodeMeli', 'MeliCode', 'ShMeli', 'Melli', 'کد ملی', 'کدملی')
    mobile        = Pick-RowValue $r @('Mobile', 'Tel', 'Phone', 'Cell', 'موبایل', 'تلفن', 'همراه')
    positionTitle = Pick-RowValue $r @('Job', 'Post', 'Position', 'Semat', 'Role', 'سمت', 'شغل')
    department    = Pick-RowValue $r @('Department', 'Unit', 'Vahed', 'Section', 'واحد', 'بخش')
    isActive      = Pick-RowValue $r @('Active', 'IsActive', 'Status', 'فعال', 'وضعیت')
    raw           = $r
  }
}

function Build-InList([bool]$isText, [string[]]$values) {
  $parts = @()
  foreach ($v in $values) {
    if ($null -ne $v -and $v.Trim() -ne '') {
      $parts += (Format-SqlLiteral $isText $v.Trim())
    }
  }
  return ($parts -join ',')
}

$bitness = Get-ProcessBitness

if (-not (Test-Path -LiteralPath $SdaPath -PathType Leaf)) {
  Write-JsonResult @{
    ok = $false
    errorCode = 'FILE_NOT_FOUND'
    bitness = $bitness
    error = "فایل دیتابیس Saman در مسیر مشخص‌شده یافت نشد: $SdaPath"
  }
  exit 2
}

$candidates = Resolve-CandidateProviders $PreferredProvider
$conn = $null
$usedProvider = ''
$lastErr = ''

foreach ($provider in $candidates) {
  try {
    # Strict Read-Only Jet/ACE OLEDB connection string (Mode=Read ONLY — never ReadOnly=1 which triggers ISAM error)
    $builder = New-Object System.Data.OleDb.OleDbConnectionStringBuilder
    $builder['Provider'] = $provider
    $builder['Data Source'] = $SdaPath
    $builder['Mode'] = 'Read'
    $builder['Persist Security Info'] = $false
    $tryConn = New-Object System.Data.OleDb.OleDbConnection($builder.ConnectionString)
    $tryConn.Open()
    $conn = $tryConn
    $usedProvider = $provider
    break
  } catch {
    $msg = $_.Exception.Message
    $lastErr = $msg
    if ($msg -match 'Not a valid password|0x80040E4D') {
      Write-JsonResult @{
        ok = $false
        errorCode = 'PASSWORD_REQUIRED'
        bitness = $bitness
        provider = $provider
        error = "فایل .sda دارای رمز دیتابیس Access است و بدون رمز باز نشد. ($msg)"
      }
      exit 5
    }
    if ($msg -match 'already opened exclusively|locked|in use|Could not use|cannot open|0x80004005') {
      Write-JsonResult @{
        ok = $false
        errorCode = 'FILE_LOCKED'
        bitness = $bitness
        provider = $provider
        error = "فایل .sda در حال استفاده انحصاری توسط نرم‌افزار Saman است و قفل شده؛ عامل بدون دست‌کاری فایل بعداً دوباره تلاش می‌کند. ($msg)"
      }
      exit 3
    }
  }
}

if ($null -eq $conn) {
  Write-JsonResult @{
    ok = $false
    errorCode = 'DRIVER_OR_BITNESS_MISMATCH'
    bitness = $bitness
    triedProviders = $candidates
    error = "اتصال فقط‌خواندنی به فایل .sda برقرار نشد. بررسی کنید Access Database Engine متناسب با معماری $bitness نصب باشد (در صورت نصب درایور 32-bit از PowerShell 32-bit استفاده کنید). جزئیات: $lastErr"
  }
  exit 4
}

try {
  # Explicitly whitelisted tables & columns ONLY (ZERO SELECT *, ZERO users/passwords/settings)
  $sanadCols = @('Code', 'number', 'temporary', 'ref', 'flags', 'ref2', 'ref3')
  $radifCols = @('Serial', 'Code', 'Gorooh', 'Kol', 'Moin', 'Id', 'Sum', 'Date', 'Sharh', 'Rate', 'Count', 'Rtype', 'Unit', 'Anbar', 'Link', 'Cref', 'Cpre', 'Cnext', 'Count1', 'Unit1', 'T2', 'T3', 'Sum2')
  $invCols = @('Code', 'قيمت_خريد', 'في', 'آخرين_في', 'واحد', 'واحد2', 'وزن خالص', 'Foroosh', 'شمارش')
  $tafsiliCols = @('id', 'ID', 'TafsiliId', 'Tafsili_Id', 'code', 'Code', 'TafsiliCode', 'CodeTafsili', 'Tafsili', 'TCode', 'C_Tafsili', 'name', 'Name', 'Title', 'Sharh', 'TafsiliName', 'Kol', 'kol', 'KolCode', 'KolId', 'C_Kol', 'Moin', 'moin', 'MoinCode', 'MoinId', 'C_Moin', 'Gorooh', 'gorooh', 'GoroohCode', 'GoroohId', 'Group', 'نام', 'کد', 'کد تفصیلی', 'تفصیلی', 'عنوان', 'شرح', 'کل', 'کد کل', 'معین', 'کد معین', 'گروه')
  $kolCols = @('Code', 'Kol', 'code', 'kol', 'KolCode', 'KolId', 'C_Kol', 'id', 'ID', 'Gorooh', 'gorooh', 'GoroohCode', 'Group', 'Name', 'name', 'Title', 'title', 'Sharh', 'sharh', 'کد', 'کل', 'کد کل', 'گروه', 'نام', 'عنوان', 'شرح')
  $moinCols = @('Kol', 'kol', 'KolCode', 'KolId', 'C_Kol', 'Code', 'Moin', 'code', 'moin', 'MoinCode', 'MoinId', 'C_Moin', 'Gorooh', 'gorooh', 'GoroohCode', 'Group', 'Name', 'name', 'Title', 'title', 'Sharh', 'sharh', 'کد', 'کل', 'کد کل', 'معین', 'کد معین', 'گروه', 'نام', 'عنوان', 'شرح')
  $personelCols = @('id', 'ID', 'Id', 'Code', 'code', 'PerCode', 'PersonCode', 'PersonalCode', 'Name', 'name', 'FName', 'FirstName', 'Fname', 'LName', 'LastName', 'Lname', 'Family', 'FullName', 'Title', 'NationalCode', 'CodeMeli', 'MeliCode', 'ShMeli', 'Melli', 'Mobile', 'Tel', 'Phone', 'Cell', 'Job', 'Post', 'Position', 'Semat', 'Role', 'Department', 'Unit', 'Vahed', 'Section', 'Active', 'IsActive', 'Status', 'نام', 'نام خانوادگی', 'نام و نام خانوادگی', 'کد', 'کد پرسنلی', 'کد ملی', 'کدملی', 'موبایل', 'تلفن', 'همراه', 'سمت', 'شغل', 'واحد', 'بخش', 'فعال', 'وضعیت')
  $unitsCols = @('type', 'Title', 'value')

  $detectedTables = @{}
  foreach ($tbl in @('sanad', 'radif', 'Inventory', 'tafsili', 'Units', 'kol', 'moin', 'personel')) {
    $c = Get-TableColumns $conn $tbl
    $detectedTables[$tbl] = $c.Count
  }

  # Resolve exact column names and types for safe Jet/ACE WHERE clauses
  $colSerial = Get-ActualColInfo $conn 'radif' 'Serial'
  $colRadifCode = Get-ActualColInfo $conn 'radif' 'Code'
  $colGorooh = Get-ActualColInfo $conn 'radif' 'Gorooh'
  $colKol = Get-ActualColInfo $conn 'radif' 'Kol'
  $colSanadCode = Get-ActualColInfo $conn 'sanad' 'Code'
  $colTafsiliId = Get-ActualColInfo $conn 'tafsili' 'id'
  $colInvCode = Get-ActualColInfo $conn 'Inventory' 'Code'

  $serialIdent = if ($colSerial) { Escape-AccessIdent $colSerial.actualName } else { '[Serial]' }
  $radifCodeIdent = if ($colRadifCode) { Escape-AccessIdent $colRadifCode.actualName } else { '[Code]' }
  $goroohIdent = if ($colGorooh) { Escape-AccessIdent $colGorooh.actualName } else { '[Gorooh]' }
  $kolIdent = if ($colKol) { Escape-AccessIdent $colKol.actualName } else { '[Kol]' }
  $sanadCodeIdent = if ($colSanadCode) { Escape-AccessIdent $colSanadCode.actualName } else { '[Code]' }
  $tafsiliIdIdent = if ($colTafsiliId) { Escape-AccessIdent $colTafsiliId.actualName } else { '[id]' }
  $invCodeIdent = if ($colInvCode) { Escape-AccessIdent $colInvCode.actualName } else { '[Code]' }

  $goroohIsText = if ($colGorooh) { [bool]$colGorooh.isText } else { $false }
  $kolIsText = if ($colKol) { [bool]$colKol.isText } else { $false }
  $serialIsText = if ($colSerial) { [bool]$colSerial.isText } else { $false }
  $radifCodeIsText = if ($colRadifCode) { [bool]$colRadifCode.isText } else { $false }
  $sanadCodeIsText = if ($colSanadCode) { [bool]$colSanadCode.isText } else { $false }
  $tafsiliIdIsText = if ($colTafsiliId) { [bool]$colTafsiliId.isText } else { $false }
  $invCodeIsText = if ($colInvCode) { [bool]$colInvCode.isText } else { $false }

  $litG0 = Format-SqlLiteral $goroohIsText '0'
  $litG2 = Format-SqlLiteral $goroohIsText '2'
  $litG6 = Format-SqlLiteral $goroohIsText '6'
  $litG12 = Format-SqlLiteral $goroohIsText '12'
  $litG13 = Format-SqlLiteral $goroohIsText '13'
  $litK112 = Format-SqlLiteral $kolIsText '112'
  $litK114 = Format-SqlLiteral $kolIsText '114'

  $relevantWhere = "(($goroohIdent = $litG2 AND ($kolIdent = $litK112 OR $kolIdent = $litK114)) OR $goroohIdent = $litG12)"

  if ($Mode -eq 'test') {
    $sampleDateRaw = $null
    $sampleRadifSql = Build-WhitelistedSelect $conn 'radif' @('Serial', 'Code', 'Date', 'Gorooh', 'Kol') '' "$serialIdent DESC" 5
    $sampleRadif = if ($sampleRadifSql) { Read-QueryRows $conn $sampleRadifSql } else { @() }
    if ($sampleRadif.Count -gt 0) { $sampleDateRaw = Pick-RowValue $sampleRadif[0] @('Date') }

    $cntRaw112 = Read-ScalarCount $conn 'radif' "($goroohIdent = $litG2 AND $kolIdent = $litK112)"
    $cntFin114 = Read-ScalarCount $conn 'radif' "($goroohIdent = $litG2 AND $kolIdent = $litK114)"
    $cntExp12 = Read-ScalarCount $conn 'radif' "($goroohIdent = $litG12)"
    $cntSup6 = Read-ScalarCount $conn 'radif' "($goroohIdent = $litG6)"
    $cntCashBank0 = Read-ScalarCount $conn 'radif' "($goroohIdent = $litG0)"
    $cntReceivable13 = Read-ScalarCount $conn 'radif' "($goroohIdent = $litG13)"

    # Pull up to 5 sample sanad.ref values for Gorooh=2, Kol IN (112, 114) to verify purchase ref format
    $samplePurchaseRefs = @()
    try {
      $pSql = Build-WhitelistedSelect $conn 'radif' @('Code') "($goroohIdent = $litG2 AND ($kolIdent = $litK112 OR $kolIdent = $litK114))" "$serialIdent DESC" 20
      if ($pSql) {
        $pRows = Read-QueryRows $conn $pSql
        $pCodes = @()
        foreach ($pr in $pRows) {
          $cv = [string](Pick-RowValue $pr @('Code'))
          if ($cv -and ($pCodes -notcontains $cv)) { $pCodes += $cv }
        }
        if ($pCodes.Count -gt 0) {
          $inP = Build-InList $sanadCodeIsText $pCodes
          $sSql = Build-WhitelistedSelect $conn 'sanad' @('Code', 'ref', 'temporary') "$sanadCodeIdent IN ($inP)"
          if ($sSql) {
            $sRows = Read-QueryRows $conn $sSql
            foreach ($sr in $sRows) {
              $rv = [string](Pick-RowValue $sr @('ref'))
              if ($rv -and ($samplePurchaseRefs -notcontains $rv) -and $samplePurchaseRefs.Count -lt 6) {
                $samplePurchaseRefs += $rv
              }
            }
          }
        }
      }
    } catch {
      # non-fatal diagnostic
    }

    Write-JsonResult @{
      ok = $true
      mode = 'test'
      bitness = $bitness
      provider = $usedProvider
      sdaPath = $SdaPath
      readOnly = $true
      detectedTableColumnCounts = $detectedTables
      sampleLatestDateRaw = $sampleDateRaw
      sampleRadifCount = $sampleRadif.Count
      diagnostics = @{
        gorooh2Kol112Count = $cntRaw112
        gorooh2Kol114Count = $cntFin114
        gorooh12Count = $cntExp12
        gorooh6Count = $cntSup6
        gorooh0Count = $cntCashBank0
        gorooh13Count = $cntReceivable13
        samplePurchaseSanadRefs = $samplePurchaseRefs
      }
    }
    exit 0
  }

  if ($Mode -eq 'export-ledger') {
    # FULL LEDGER EXPORT MODE:
    # Reads kol, moin, tafsili, personel (when requested) and ALL sanad/radif rows (including production)
    # incrementally from SyncStartDate onward. Strictly read-only & whitelisted columns only.
    $kolRows = New-Object 'System.Collections.Generic.List[object]'
    $moinRows = New-Object 'System.Collections.Generic.List[object]'
    $tafsiliLedgerRows = New-Object 'System.Collections.Generic.List[object]'
    $personelRows = New-Object 'System.Collections.Generic.List[object]'
    $refReadErrors = @()

    if ($IncludeReferenceTables) {
      try {
        $kSql = Build-WhitelistedSelect $conn 'kol' $kolCols
        if ($kSql) {
          foreach ($kr in (Read-QueryRows $conn $kSql)) {
            $kolRows.Add((Normalize-KolRow $kr))
          }
        }
      } catch {
        $refReadErrors += "kol: $($_.Exception.Message)"
      }

      try {
        $mSql = Build-WhitelistedSelect $conn 'moin' $moinCols
        if ($mSql) {
          foreach ($mr in (Read-QueryRows $conn $mSql)) {
            $moinRows.Add((Normalize-MoinRow $mr))
          }
        }
      } catch {
        $refReadErrors += "moin: $($_.Exception.Message)"
      }

      try {
        $tfSql = Build-WhitelistedSelect $conn 'tafsili' $tafsiliCols
        if ($tfSql) {
          foreach ($tr in (Read-QueryRows $conn $tfSql)) {
            $tafsiliLedgerRows.Add((Normalize-TafsiliLedgerRow $tr))
          }
        }
      } catch {
        $refReadErrors += "tafsili: $($_.Exception.Message)"
      }

      try {
        # Read all non-sensitive business columns from personel so ERP Personnel Detail Modal shows full info
        $allPersonelCols = Get-TableColumns $conn 'personel'
        $safePersonelCols = @()
        foreach ($pc in $allPersonelCols) {
          if ($pc -and ($pc -notmatch '(?i)(pass|pwd|secret|token|pin|hash|key|salt)')) {
            $safePersonelCols += $pc
          }
        }
        if ($safePersonelCols.Count -eq 0) {
          $safePersonelCols = $personelCols
        }
        $pSql = Build-WhitelistedSelect $conn 'personel' $safePersonelCols
        if ($pSql) {
          foreach ($pr in (Read-QueryRows $conn $pSql)) {
            $personelRows.Add((Normalize-PersonelRow $pr))
          }
        }
      } catch {
        $refReadErrors += "personel: $($_.Exception.Message)"
      }
    }

    if ($OnlyReferenceTables) {
      Write-JsonResult @{
        ok = $true
        mode = 'export-ledger'
        referenceOnly = $true
        bitness = $bitness
        provider = $usedProvider
        syncStartDate = $SyncStartDate
        lastRadifSerial = $LastRadifSerial
        hasMore = $false
        kol = $kolRows.ToArray()
        moin = $moinRows.ToArray()
        tafsili = $tafsiliLedgerRows.ToArray()
        personel = $personelRows.ToArray()
        sanad = @()
        radif = @()
        refReadErrors = $refReadErrors
      }
      exit 0
    }

    $start8 = Parse-JalaliDigits8 $SyncStartDate
    $end8 = Parse-JalaliDigits8 $SyncEndDate
    $startSlash = if ($start8) { "$($start8.Substring(0,4))/$($start8.Substring(4,2))/$($start8.Substring(6,2))" } else { '' }
    $endSlash = if ($end8) { "$($end8.Substring(0,4))/$($end8.Substring(4,2))/$($end8.Substring(6,2))" } else { '' }
    $startDash = if ($start8) { "$($start8.Substring(0,4))-$($start8.Substring(4,2))-$($start8.Substring(6,2))" } else { '' }
    $endDash = if ($end8) { "$($end8.Substring(0,4))-$($end8.Substring(4,2))-$($end8.Substring(6,2))" } else { '' }

    $dateFilterMode = 'none'
    $sqlDateWhere = ''
    $serialExpr = if ($serialIsText) { "VAL($serialIdent)" } else { $serialIdent }

    # Probe up to 10 recent non-empty Date values so we only apply SQL date filtering when the column
    # uses a strictly fixed-width comparable format (numeric 8-digit, text 8-digit, or zero-padded YYYY/MM/DD / YYYY-MM-DD).
    # We intentionally do NOT include (Date IS NULL OR Date = 0) in the primary scan because sibling lookup below
    # fetches 100% of sibling rows for every matched sanad.Code without any date filter.
    if ($start8 -or $end8) {
      $colDate = Get-ActualColInfo $conn 'radif' 'Date'
      if ($colDate) {
        $dateIdent = Escape-AccessIdent $colDate.actualName
        try {
          $probeWhere = if ($colDate.isText) { "$dateIdent IS NOT NULL AND $dateIdent <> ''" } else { "$dateIdent IS NOT NULL AND $dateIdent > 0" }
          $probeSql = Build-WhitelistedSelect $conn 'radif' @('Date') $probeWhere "$serialExpr DESC" 10
          if ($probeSql) {
            $probeRows = Read-QueryRows $conn $probeSql
            $probeVals = @()
            foreach ($pr in $probeRows) {
              $pv = Convert-ToAsciiDigits ([string](Pick-RowValue $pr @('Date')))
              if ($pv) { $probeVals += $pv }
            }
            if ($probeVals.Count -gt 0) {
              $allNum8 = (-not $colDate.isText) -and (@($probeVals | Where-Object { $_ -notmatch '^1[34]\d{6}$' }).Count -eq 0)
              $allTxt8 = $colDate.isText -and (@($probeVals | Where-Object { $_ -notmatch '^1[34]\d{6}$' }).Count -eq 0)
              $allTxtSlash = $colDate.isText -and (@($probeVals | Where-Object { $_ -notmatch '^1[34]\d{2}/\d{2}/\d{2}$' }).Count -eq 0)
              $allTxtDash = $colDate.isText -and (@($probeVals | Where-Object { $_ -notmatch '^1[34]\d{2}-\d{2}-\d{2}$' }).Count -eq 0)

              $conds = @()
              if ($allNum8) {
                $dateFilterMode = 'sql_num8'
                if ($start8) { $conds += "$dateIdent >= $start8" }
                if ($end8) { $conds += "$dateIdent <= $end8" }
              } elseif ($allTxt8) {
                $dateFilterMode = 'sql_txt8'
                if ($start8) { $conds += "$dateIdent >= '$start8'" }
                if ($end8) { $conds += "$dateIdent <= '$end8'" }
              } elseif ($allTxtSlash) {
                $dateFilterMode = 'sql_txt_slash'
                if ($startSlash) { $conds += "$dateIdent >= '$startSlash'" }
                if ($endSlash) { $conds += "$dateIdent <= '$endSlash'" }
              } elseif ($allTxtDash) {
                $dateFilterMode = 'sql_txt_dash'
                if ($startDash) { $conds += "$dateIdent >= '$startDash'" }
                if ($endDash) { $conds += "$dateIdent <= '$endDash'" }
              } else {
                $dateFilterMode = 'memory_fallback'
              }
              if ($conds.Count -gt 0) {
                $sqlDateWhere = '(' + ($conds -join ' AND ') + ')'
              }
            }
          }
        } catch {
          $dateFilterMode = 'memory_fallback'
        }
      }
    }

    # Scan sequentially inside the same open OLEDB connection; if memory fallback skips an entire old page,
    # advance up to 12 internal pages in one invocation so historical rows are skipped in milliseconds.
    $cursorSerial = $LastRadifSerial
    $primaryHasMore = $false
    $maxLedgerSerial = $LastRadifSerial
    $ledgerSanadCodes = New-Object 'System.Collections.Generic.List[string]'
    $seenSanadCodeSet = @{}
    $radifBySerial = @{}
    $ledgerRadifRows = New-Object 'System.Collections.Generic.List[object]'
    $skippedByDateCount = 0
    $maxInternalScans = if ($dateFilterMode -eq 'memory_fallback') { 12 } else { 1 }

    for ($scanIdx = 0; $scanIdx -lt $maxInternalScans; $scanIdx++) {
      $ledgerWhereParts = @()
      if ($cursorSerial -and ($cursorSerial -match '^\d+$')) {
        if ($serialIsText) {
          $ledgerWhereParts += "VAL($serialIdent) > $cursorSerial"
        } else {
          $serialLit = Format-SqlLiteral $false $cursorSerial
          $ledgerWhereParts += "$serialIdent > $serialLit"
        }
      }
      if ($sqlDateWhere) {
        $ledgerWhereParts += $sqlDateWhere
      }

      $ledgerWhere = ($ledgerWhereParts -join ' AND ')
      $ledgerRadifSql = Build-WhitelistedSelect $conn 'radif' $radifCols $ledgerWhere "$serialExpr ASC" $MaxRadifRows
      $rawLedgerRadif = if ($ledgerRadifSql) { Read-QueryRows $conn $ledgerRadifSql } else { @() }

      $primaryHasMore = ($rawLedgerRadif.Count -ge $MaxRadifRows)
      $pageMaxSerial = $cursorSerial

      foreach ($r in $rawLedgerRadif) {
        $norm = Normalize-RadifRow $r
        $sStr = [string]$norm['Serial']
        if ($sStr -match '^\d+$') {
          if (-not $pageMaxSerial -or ([long]$sStr -gt [long]$pageMaxSerial)) {
            $pageMaxSerial = $sStr
          }
        }

        if ($dateFilterMode -eq 'memory_fallback' -and ($start8 -or $end8)) {
          $rowD8 = Parse-JalaliDigits8 ([string]$norm['Date'])
          if ($rowD8) {
            if (($start8 -and ($rowD8 -lt $start8)) -or ($end8 -and ($rowD8 -gt $end8))) {
              $skippedByDateCount++
              continue
            }
          }
        }

        if ($sStr) {
          if (-not $radifBySerial.ContainsKey($sStr)) {
            $radifBySerial[$sStr] = $true
            $ledgerRadifRows.Add($norm)
          }
        } else {
          $ledgerRadifRows.Add($norm)
        }
        $sc = [string]$norm['Code']
        if ($sc -and (-not $seenSanadCodeSet.ContainsKey($sc))) {
          $seenSanadCodeSet[$sc] = $true
          $ledgerSanadCodes.Add($sc)
        }
      }

      $maxLedgerSerial = $pageMaxSerial
      if ($ledgerRadifRows.Count -gt 0 -or (-not $primaryHasMore) -or ($pageMaxSerial -eq $cursorSerial)) {
        break
      }
      $cursorSerial = $pageMaxSerial
    }

    # Fetch ALL sibling radif rows for every sanad.Code in this batch (NO date/serial filter)
    # so multi-row (>2 lines) vouchers and cross-batch vouchers are ALWAYS 100% complete and balanced!
    $sanadCodeArray = $ledgerSanadCodes.ToArray()
    for ($offset = 0; $offset -lt $sanadCodeArray.Count; $offset += 100) {
      $endIdx = [Math]::Min($offset + 99, $sanadCodeArray.Count - 1)
      $slice = $sanadCodeArray[$offset..$endIdx]
      $radifInList = Build-InList $radifCodeIsText $slice
      if ($radifInList) {
        $sibSql = Build-WhitelistedSelect $conn 'radif' $radifCols "$radifCodeIdent IN ($radifInList)" "$serialExpr ASC" 0
        if ($sibSql) {
          foreach ($sr in (Read-QueryRows $conn $sibSql)) {
            $normSib = Normalize-RadifRow $sr
            $sibSerial = [string]$normSib['Serial']
            if ($sibSerial -and $radifBySerial.ContainsKey($sibSerial)) {
              continue
            }
            if ($sibSerial) { $radifBySerial[$sibSerial] = $true }
            $ledgerRadifRows.Add($normSib)
          }
        }
      }
    }

    $ledgerSanadRows = New-Object 'System.Collections.Generic.List[object]'
    for ($offset = 0; $offset -lt $sanadCodeArray.Count; $offset += 100) {
      $endIdx = [Math]::Min($offset + 99, $sanadCodeArray.Count - 1)
      $slice = $sanadCodeArray[$offset..$endIdx]
      $inList = Build-InList $sanadCodeIsText $slice
      if ($inList) {
        $sSql = Build-WhitelistedSelect $conn 'sanad' $sanadCols "$sanadCodeIdent IN ($inList)"
        if ($sSql) {
          foreach ($sr in (Read-QueryRows $conn $sSql)) {
            $ledgerSanadRows.Add((Normalize-SanadRow $sr))
          }
        }
      }
    }

    Write-JsonResult @{
      ok = $true
      mode = 'export-ledger'
      bitness = $bitness
      provider = $usedProvider
      syncStartDate = $SyncStartDate
      syncEndDate = $SyncEndDate
      dateFilterMode = $dateFilterMode
      skippedByDateCount = $skippedByDateCount
      lastRadifSerial = $maxLedgerSerial
      hasMore = $primaryHasMore
      kol = $kolRows.ToArray()
      moin = $moinRows.ToArray()
      tafsili = $tafsiliLedgerRows.ToArray()
      personel = $personelRows.ToArray()
      sanad = $ledgerSanadRows.ToArray()
      radif = $ledgerRadifRows.ToArray()
      refReadErrors = $refReadErrors
    }
    exit 0
  }

  if ($Mode -eq 'export-ledger-category') {
    if (-not $CategoryFilterFile -or -not (Test-Path -LiteralPath $CategoryFilterFile)) {
      Write-JsonResult @{
        ok = $false
        errorCode = 'MISSING_CATEGORY_FILTER'
        error = 'فایل فیلتر نوع سند (CategoryFilterFile) یافت نشد.'
      }
      exit 0
    }

    $filterRaw = Get-Content -LiteralPath $CategoryFilterFile -Raw -Encoding UTF8
    $filterObj = $filterRaw | ConvertFrom-Json
    $targetCategory = [string]$filterObj.category
    $includeEmpty = [bool]$filterObj.includeEmpty
    $includeSet = @{}
    $excludeSet = @{}
    if ($filterObj.patternKeys) {
      foreach ($pk in $filterObj.patternKeys) {
        $pks = ([string]$pk).Trim()
        if ($pks) { $includeSet[$pks] = $true }
      }
    }
    if ($filterObj.excludePatternKeys) {
      foreach ($pk in $filterObj.excludePatternKeys) {
        $pks = ([string]$pk).Trim()
        if ($pks) { $excludeSet[$pks] = $true }
      }
    }

    $start8 = Parse-JalaliDigits8 ([string]$SyncStartDate)
    $end8 = Parse-JalaliDigits8 ([string]$SyncEndDate)

    function Normalize-RefTextLocal([string]$raw) {
      if (-not $raw) { return '' }
      $t = Convert-ToAsciiDigits $raw
      $t = $t.Replace([char]0x064A, [char]0x06CC).Replace([char]0x0649, [char]0x06CC).Replace([char]0x0643, [char]0x06A9).Replace([char]0x0629, [char]0x0647)
      $t = $t -replace '[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]', ''
      return $t.Trim()
    }

    function Extract-RefPatternKeyLocal([string]$raw) {
      $c = Normalize-RefTextLocal $raw
      if (-not $c) { return '__EMPTY__' }
      $d = $c -replace '[‐‑–—−]', '-'
      $d = $d -replace '\s*-\s*', '-'
      $d = $d -replace '\s*_\s*', '_'
      $d = $d -replace '\s+', ' '
      $d = ($d -replace '\d+', '#').Trim()
      if (-not $d) { return '__EMPTY__' }
      return $d
    }

    function Resolve-BuiltinRefCategoryLocal([string]$cleaned) {
      $dash = '[-‐‑–—−ـ_/]'
      if ($cleaned -match "(?:^|\s|$dash)ب\s*خ\s*$dash\s*(\d+)" -or $cleaned -match "(\d+)\s*$dash\s*ب\s*خ(?:$|\s|$dash)") { return 'purchase_return' }
      if ($cleaned -match "(?:^|\s|$dash)ب\s*ف\s*$dash\s*(\d+)" -or $cleaned -match "(\d+)\s*$dash\s*ب\s*ف(?:$|\s|$dash)") { return 'sale_return' }
      if ($cleaned -match '(?:^|\s|_)پ\s*_\s*(\d+)' -or $cleaned -match '(\d+)\s*_\s*پ(?:$|\s|_)') { return 'payroll' }
      if ($cleaned -match "(?:$dash\s*ف\s*$dash?|ف\s*$dash)\s*(\d+)" -or $cleaned -match "(\d+)\s*$dash\s*ف(?:$|\s|$dash)") { return 'sale' }
      if ($cleaned -match "(?:$dash\s*خ\s*$dash?|خ\s*$dash)\s*(\d+)" -or $cleaned -match "(\d+)\s*$dash\s*خ(?:$|\s|$dash)") { return 'purchase' }
      return 'general'
    }

    $sanadScanSql = Build-WhitelistedSelect $conn 'sanad' $sanadCols '' '' 0
    $allSanadRows = if ($sanadScanSql) { Read-QueryRows $conn $sanadScanSql } else { @() }

    $matchedSanadMap = @{}
    $matchedSanadList = New-Object 'System.Collections.Generic.List[object]'
    $matchedCodes = New-Object 'System.Collections.Generic.List[string]'

    foreach ($sr in $allSanadRows) {
      $ns = Normalize-SanadRow $sr
      $sCode = [string]$ns['Code']
      if (-not $sCode) { continue }

      $displayRef = ''
      foreach ($rv in @($ns['ref'], $ns['ref2'], $ns['ref3'])) {
        $rvNorm = Normalize-RefTextLocal ([string]$rv)
        if ($rvNorm) { $displayRef = $rvNorm; break }
      }

      $matchedCat = $false
      if (-not $displayRef) {
        $matchedCat = $includeEmpty
      } else {
        $pk = Extract-RefPatternKeyLocal $displayRef
        if ($includeSet.ContainsKey($pk)) {
          $matchedCat = $true
        } elseif ($excludeSet.ContainsKey($pk)) {
          $matchedCat = $false
        } else {
          $bCat = Resolve-BuiltinRefCategoryLocal $displayRef
          $matchedCat = ($bCat -eq $targetCategory)
        }
      }

      if ($matchedCat -and -not $matchedSanadMap.ContainsKey($sCode)) {
        $matchedSanadMap[$sCode] = $ns
        $matchedCodes.Add($sCode)
      }
    }

    $catRadifList = New-Object 'System.Collections.Generic.List[object]'
    $finalSanadCodeSet = @{}
    $serialExpr = if ($serialIsText) { "VAL($serialIdent)" } else { $serialIdent }

    for ($offset = 0; $offset -lt $matchedCodes.Count; $offset += 100) {
      $endIdx = [Math]::Min($offset + 99, $matchedCodes.Count - 1)
      $slice = $matchedCodes[$offset..$endIdx]
      $radifInList = Build-InList $radifCodeIsText $slice
      if (-not $radifInList) { continue }
      $rSql = Build-WhitelistedSelect $conn 'radif' $radifCols "$radifCodeIdent IN ($radifInList)" "$serialExpr ASC" 0
      if (-not $rSql) { continue }
      $rowsForChunk = Read-QueryRows $conn $rSql

      # Group by sanad.Code so date-range check keeps 100% of sibling rows for balanced vouchers
      $groupedByCode = @{}
      foreach ($rr in $rowsForChunk) {
        $nr = Normalize-RadifRow $rr
        $sc = [string]$nr['Code']
        if (-not $sc) { continue }
        if (-not $groupedByCode.ContainsKey($sc)) {
          $groupedByCode[$sc] = New-Object 'System.Collections.Generic.List[object]'
        }
        $groupedByCode[$sc].Add($nr)
      }

      foreach ($sc in $groupedByCode.Keys) {
        $grp = $groupedByCode[$sc]
        $inRange = $true
        if ($start8 -or $end8) {
          $foundDated = $false
          $anyMatch = $false
          foreach ($item in $grp) {
            $d8 = Parse-JalaliDigits8 ([string]$item['Date'])
            if ($d8) {
              $foundDated = $true
              $okMin = (-not $start8) -or ($d8 -ge $start8)
              $okMax = (-not $end8) -or ($d8 -le $end8)
              if ($okMin -and $okMax) { $anyMatch = $true; break }
            }
          }
          if ($foundDated -and -not $anyMatch) { $inRange = $false }
        }
        if ($inRange) {
          $finalSanadCodeSet[$sc] = $true
          foreach ($item in $grp) { $catRadifList.Add($item) }
        }
      }
    }

    foreach ($sc in $finalSanadCodeSet.Keys) {
      if ($matchedSanadMap.ContainsKey($sc)) {
        $matchedSanadList.Add($matchedSanadMap[$sc])
      }
    }

    Write-JsonResult @{
      ok = $true
      mode = 'export-ledger-category'
      category = $targetCategory
      bitness = $bitness
      provider = $usedProvider
      matchedSanadCount = $matchedSanadList.Count
      sanad = $matchedSanadList.ToArray()
      radif = $catRadifList.ToArray()
    }
    exit 0
  }

  # EXPORT MODE: Incremental read strictly for relevant purchases (Gorooh=2, Kol=112/114) & expenses (Gorooh=12)
  $whereParts = @($relevantWhere)
  $serialExpr = if ($serialIsText) { "VAL($serialIdent)" } else { $serialIdent }
  if ($LastRadifSerial -and ($LastRadifSerial -match '^\d+$')) {
    if ($serialIsText) {
      $whereParts += "VAL($serialIdent) > $LastRadifSerial"
    } else {
      $serialLit = Format-SqlLiteral $false $LastRadifSerial
      $whereParts += "$serialIdent > $serialLit"
    }
  }
  $whereRadif = ($whereParts -join ' AND ')
  $radifSql = Build-WhitelistedSelect $conn 'radif' $radifCols $whereRadif "$serialExpr ASC" $MaxRadifRows
  $rawPrimaryRadif = if ($radifSql) { Read-QueryRows $conn $radifSql } else { @() }

  $primaryRadifRows = @()
  foreach ($r in $rawPrimaryRadif) {
    $primaryRadifRows += (Normalize-RadifRow $r)
  }

  # CRITICAL: Compute pagination & maxSerial STRICTLY from primary rows BEFORE merging sibling Gorooh=6 rows!
  $primaryCount = $primaryRadifRows.Count
  $maxSerial = $LastRadifSerial
  foreach ($r in $primaryRadifRows) {
    $sStr = [string]$r['Serial']
    if ($sStr -match '^\d+$') {
      if (-not $maxSerial -or ([long]$sStr -gt [long]$maxSerial)) {
        $maxSerial = $sStr
      }
    }
  }

  # Collect distinct sanad.Code values referenced by this batch of primary radif rows
  $sanadCodes = @()
  $purchaseSanadCodes = @()
  foreach ($r in $primaryRadifRows) {
    $codeVal = [string]$r['Code']
    if ($codeVal) {
      if ($sanadCodes -notcontains $codeVal) {
        $sanadCodes += $codeVal
      }
      if ([string]$r['Gorooh'] -eq '2' -and ($purchaseSanadCodes -notcontains $codeVal)) {
        $purchaseSanadCodes += $codeVal
      }
    }
  }

  # Load matching sanad headers in chunks of 100 codes (canonical normalized keys)
  $sanadRows = @()
  for ($offset = 0; $offset -lt $sanadCodes.Count; $offset += 100) {
    $slice = $sanadCodes[$offset..([Math]::Min($offset + 99, $sanadCodes.Count - 1))]
    $inList = Build-InList $sanadCodeIsText $slice
    if ($inList) {
      $sanadSql = Build-WhitelistedSelect $conn 'sanad' $sanadCols "$sanadCodeIdent IN ($inList)"
      if ($sanadSql) {
        $rawSanad = Read-QueryRows $conn $sanadSql
        foreach ($sr in $rawSanad) {
          $sanadRows += (Normalize-SanadRow $sr)
        }
      }
    }
  }

  # Pull ALL non-production sibling radif rows (excluding Gorooh=3 production/manufacturing)
  # for EVERY sanadCode in this batch (purchases AND expenses) so ERP Accounting receives complete balanced vouchers.
  $litG3 = Format-SqlLiteral $goroohIsText '3'
  $extraSiblingRadif = @()
  for ($offset = 0; $offset -lt $sanadCodes.Count; $offset += 100) {
    $slice = $sanadCodes[$offset..([Math]::Min($offset + 99, $sanadCodes.Count - 1))]
    $inList = Build-InList $radifCodeIsText $slice
    if ($inList) {
      $sibSql = Build-WhitelistedSelect $conn 'radif' $radifCols "$radifCodeIdent IN ($inList) AND ($goroohIdent IS NULL OR $goroohIdent <> $litG3)"
      if ($sibSql) {
        $rawSib = Read-QueryRows $conn $sibSql
        foreach ($sr in $rawSib) {
          $extraSiblingRadif += (Normalize-RadifRow $sr)
        }
      }
    }
  }

  # Merge primary + sibling Gorooh=6/0 rows without duplicates by Serial
  $radifRows = @()
  $seenSerials = @{}
  foreach ($r in $primaryRadifRows) {
    $sk = [string]$r['Serial']
    $radifRows += $r
    if ($sk) { $seenSerials[$sk] = $true }
  }
  foreach ($sr in $extraSiblingRadif) {
    $sk = [string]$sr['Serial']
    if ($sk -and -not $seenSerials.ContainsKey($sk)) {
      $radifRows += $sr
      $seenSerials[$sk] = $true
    }
  }

  # Collect distinct tafsili IDs referenced by radifRows (Id, T2, T3 — covers both items and Group 6 suppliers)
  $tafsiliIds = @()
  foreach ($r in $radifRows) {
    foreach ($colKey in @('Id', 'T2', 'T3')) {
      $tid = [string]$r[$colKey]
      if ($tid -and $tid -ne '0' -and ($tafsiliIds -notcontains $tid)) {
        $tafsiliIds += $tid
      }
    }
  }

  $tafsiliRows = @()
  for ($offset = 0; $offset -lt $tafsiliIds.Count; $offset += 100) {
    $slice = $tafsiliIds[$offset..([Math]::Min($offset + 99, $tafsiliIds.Count - 1))]
    $inList = Build-InList $tafsiliIdIsText $slice
    if ($inList) {
      $tSql = Build-WhitelistedSelect $conn 'tafsili' $tafsiliCols "$tafsiliIdIdent IN ($inList)"
      if ($tSql) {
        $rawT = Read-QueryRows $conn $tSql
        foreach ($tr in $rawT) {
          $tafsiliRows += [ordered]@{
            id   = Pick-RowValue $tr @('id')
            code = Pick-RowValue $tr @('code', 'کد')
            name = Pick-RowValue $tr @('name', 'Title', 'Sharh', 'نام', 'عنوان')
          }
        }
      }
    }
  }

  # Read Units lookup (small reference table, explicit columns only)
  $unitsSql = Build-WhitelistedSelect $conn 'Units' $unitsCols
  $unitRows = @()
  if ($unitsSql) {
    $rawUnits = Read-QueryRows $conn $unitsSql
    foreach ($ur in $rawUnits) {
      $unitRows += (Normalize-UnitRow $ur)
    }
  }

  # Read matching Inventory codes only (explicit columns only)
  $invCodes = @()
  foreach ($tr in $tafsiliRows) {
    $c = [string]$tr['code']
    if ($c -and ($invCodes -notcontains $c)) { $invCodes += $c }
  }
  $inventoryRows = @()
  for ($offset = 0; $offset -lt $invCodes.Count; $offset += 100) {
    $slice = $invCodes[$offset..([Math]::Min($offset + 99, $invCodes.Count - 1))]
    $inList = Build-InList $invCodeIsText $slice
    if ($inList) {
      $invSql = Build-WhitelistedSelect $conn 'Inventory' $invCols "$invCodeIdent IN ($inList)"
      if ($invSql) {
        $rawInv = Read-QueryRows $conn $invSql
        foreach ($ir in $rawInv) {
          $inventoryRows += (Normalize-InventoryRow $ir)
        }
      }
    }
  }

  Write-JsonResult @{
    ok = $true
    mode = 'export'
    bitness = $bitness
    provider = $usedProvider
    lastRadifSerial = $maxSerial
    hasMore = ($primaryCount -ge $MaxRadifRows)
    primaryRowCount = $primaryCount
    siblingRowCount = $extraSiblingRadif.Count
    sanad = $sanadRows
    radif = $radifRows
    tafsili = $tafsiliRows
    inventory = $inventoryRows
    units = $unitRows
  }
} catch {
  Write-JsonResult @{
    ok = $false
    errorCode = 'READER_QUERY_ERROR'
    bitness = $bitness
    provider = $usedProvider
    error = "خطا هنگام خواندن جداول فایل .sda: $($_.Exception.Message)"
  }
  exit 6
} finally {
  if ($null -ne $conn) {
    $conn.Close()
    $conn.Dispose()
  }
}
