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
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$SdaPath,

  [ValidateSet('test', 'export')]
  [string]$Mode = 'test',

  [string]$LastRadifSerial = '',

  [int]$MaxRadifRows = 800,

  [string]$PreferredProvider = 'auto'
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

$script:ActualTableNames = @{}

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

function Get-TableColumns([System.Data.OleDb.OleDbConnection]$conn, [string]$tableName) {
  $cols = @()
  $resolvedTable = Resolve-ActualTableName $conn $tableName
  $schema = $conn.GetOleDbSchemaTable([System.Data.OleDb.OleDbSchemaGuid]::Columns, @($null, $null, $resolvedTable, $null))
  foreach ($row in $schema.Rows) {
    $cols += [string]$row['COLUMN_NAME']
  }
  return $cols
}

function Escape-AccessIdent([string]$name) {
  return '[' + ($name -replace '\]', ']]') + ']'
}

function Build-WhitelistedSelect([System.Data.OleDb.OleDbConnection]$conn, [string]$tableName, [string[]]$allowedCols, [string]$whereClause = '', [string]$orderBy = '', [int]$topN = 0) {
  $resolvedTable = Resolve-ActualTableName $conn $tableName
  $actualCols = Get-TableColumns $conn $resolvedTable
  if ($actualCols.Count -eq 0) {
    return $null
  }
  $actualLookup = @{}
  foreach ($c in $actualCols) {
    $normKey = Normalize-IdentKey $c
    if (-not $actualLookup.ContainsKey($normKey)) {
      $actualLookup[$normKey] = $c
    }
  }
  $selected = @()
  $seenSelected = @{}
  foreach ($wanted in $allowedCols) {
    $key = Normalize-IdentKey $wanted
    if ($actualLookup.ContainsKey($key)) {
      $actualName = $actualLookup[$key]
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

function Read-QueryRows([System.Data.OleDb.OleDbConnection]$conn, [string]$sql, [hashtable]$params = @{}) {
  $cmd = $conn.CreateCommand()
  $cmd.CommandText = $sql
  $cmd.CommandTimeout = 30
  foreach ($k in $params.Keys) {
    $p = $cmd.Parameters.Add($k, [System.Data.OleDb.OleDbType]::VarChar)
    $p.Value = $params[$k]
  }
  $reader = $cmd.ExecuteReader()
  $rows = @()
  try {
    $fieldCount = $reader.FieldCount
    while ($reader.Read()) {
      $item = [ordered]@{}
      for ($i = 0; $i -lt $fieldCount; $i++) {
        $colName = $reader.GetName($i)
        $val = $reader.GetValue($i)
        if ($val -is [System.DBNull]) {
          $item[$colName] = $null
        } elseif ($val -is [DateTime]) {
          $item[$colName] = $val.ToString('yyyy-MM-ddTHH:mm:ss')
        } else {
          $item[$colName] = $val
        }
      }
      $rows += $item
    }
  } finally {
    $reader.Close()
  }
  return $rows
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
  $tafsiliCols = @('id', 'code', 'name', 'Code', 'Name', 'Title', 'Sharh')
  $unitsCols = @('type', 'Title', 'value')

  $detectedTables = @{}
  foreach ($tbl in @('sanad', 'radif', 'Inventory', 'tafsili', 'Units')) {
    $c = Get-TableColumns $conn $tbl
    $detectedTables[$tbl] = $c.Count
  }

  if ($Mode -eq 'test') {
    $sampleDateRaw = $null
    $sampleRadifSql = Build-WhitelistedSelect $conn 'radif' @('Serial', 'Code', 'Date', 'Gorooh', 'Kol') '' '[Serial] DESC' 5
    $sampleRadif = if ($sampleRadifSql) { Read-QueryRows $conn $sampleRadifSql } else { @() }
    if ($sampleRadif.Count -gt 0) { $sampleDateRaw = $sampleRadif[0]['Date'] }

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
    }
    exit 0
  }

  # EXPORT MODE: Incremental read by radif.Serial (strictly whitelisted columns)
  $whereRadif = ''
  if ($LastRadifSerial -and ($LastRadifSerial -match '^\d+$')) {
    $whereRadif = "[Serial] > $LastRadifSerial"
  }
  $radifSql = Build-WhitelistedSelect $conn 'radif' $radifCols $whereRadif '[Serial] ASC' $MaxRadifRows
  $radifRows = if ($radifSql) { Read-QueryRows $conn $radifSql } else { @() }

  # Collect distinct sanad.Code values referenced by this batch of radif rows
  $sanadCodes = @()
  foreach ($r in $radifRows) {
    $codeVal = [string]$r['Code']
    if ($codeVal -and ($sanadCodes -notcontains $codeVal)) {
      $sanadCodes += $codeVal
    }
  }

  # Load matching sanad headers in chunks of 100 codes
  $sanadRows = @()
  for ($offset = 0; $offset -lt $sanadCodes.Count; $offset += 100) {
    $slice = $sanadCodes[$offset..([Math]::Min($offset + 99, $sanadCodes.Count - 1))]
    $inList = ($slice | ForEach-Object {
      if ($_ -match '^\d+$') { $_ } else { "'" + ($_ -replace "'", "''") + "'" }
    }) -join ','
    if ($inList) {
      $sanadSql = Build-WhitelistedSelect $conn 'sanad' $sanadCols "[Code] IN ($inList)"
      if ($sanadSql) {
        $sanadRows += Read-QueryRows $conn $sanadSql
      }
    }
  }

  # Also pull sibling Gorooh=6 (supplier) radif rows for the same sanad.Code values so supplier resolution works across batch boundaries
  $extraSupplierRadif = @()
  for ($offset = 0; $offset -lt $sanadCodes.Count; $offset += 100) {
    $slice = $sanadCodes[$offset..([Math]::Min($offset + 99, $sanadCodes.Count - 1))]
    $inList = ($slice | ForEach-Object {
      if ($_ -match '^\d+$') { $_ } else { "'" + ($_ -replace "'", "''") + "'" }
    }) -join ','
    if ($inList) {
      $supSql = Build-WhitelistedSelect $conn 'radif' $radifCols "[Code] IN ($inList) AND [Gorooh] = 6"
      if ($supSql) {
        $extraSupplierRadif += Read-QueryRows $conn $supSql
      }
    }
  }

  # Merge extra supplier rows without duplicates by Serial
  $seenSerials = @{}
  foreach ($r in $radifRows) { $seenSerials[[string]$r['Serial']] = $true }
  foreach ($sr in $extraSupplierRadif) {
    $sk = [string]$sr['Serial']
    if ($sk -and -not $seenSerials.ContainsKey($sk)) {
      $radifRows += $sr
      $seenSerials[$sk] = $true
    }
  }

  # Collect distinct tafsili IDs referenced by radifRows
  $tafsiliIds = @()
  foreach ($r in $radifRows) {
    $tid = [string]$r['Id']
    if ($tid -and ($tafsiliIds -notcontains $tid)) {
      $tafsiliIds += $tid
    }
  }

  $tafsiliRows = @()
  for ($offset = 0; $offset -lt $tafsiliIds.Count; $offset += 100) {
    $slice = $tafsiliIds[$offset..([Math]::Min($offset + 99, $tafsiliIds.Count - 1))]
    $inList = ($slice | ForEach-Object {
      if ($_ -match '^\d+$') { $_ } else { "'" + ($_ -replace "'", "''") + "'" }
    }) -join ','
    if ($inList) {
      $tSql = Build-WhitelistedSelect $conn 'tafsili' $tafsiliCols "[id] IN ($inList)"
      if ($tSql) {
        $rawT = Read-QueryRows $conn $tSql
        foreach ($tr in $rawT) {
          $tafsiliRows += [ordered]@{
            id = if ($null -ne $tr['id']) { $tr['id'] } else { $tr['Id'] }
            code = if ($null -ne $tr['code']) { $tr['code'] } elseif ($null -ne $tr['Code']) { $tr['Code'] } else { $null }
            name = if ($null -ne $tr['name']) { $tr['name'] } elseif ($null -ne $tr['Name']) { $tr['Name'] } elseif ($null -ne $tr['Title']) { $tr['Title'] } else { $tr['Sharh'] }
          }
        }
      }
    }
  }

  # Read Units lookup (small reference table, explicit columns only)
  $unitsSql = Build-WhitelistedSelect $conn 'Units' $unitsCols
  $unitRows = if ($unitsSql) { Read-QueryRows $conn $unitsSql } else { @() }

  # Read matching Inventory codes only (explicit columns only)
  $invCodes = @()
  foreach ($tr in $tafsiliRows) {
    $c = [string]$tr['code']
    if ($c -and ($invCodes -notcontains $c)) { $invCodes += $c }
  }
  $inventoryRows = @()
  for ($offset = 0; $offset -lt $invCodes.Count; $offset += 100) {
    $slice = $invCodes[$offset..([Math]::Min($offset + 99, $invCodes.Count - 1))]
    $inList = ($slice | ForEach-Object {
      if ($_ -match '^\d+$') { $_ } else { "'" + ($_ -replace "'", "''") + "'" }
    }) -join ','
    if ($inList) {
      $invSql = Build-WhitelistedSelect $conn 'Inventory' $invCols "[Code] IN ($inList)"
      if ($invSql) {
        $inventoryRows += Read-QueryRows $conn $invSql
      }
    }
  }

  $maxSerial = $LastRadifSerial
  foreach ($r in $radifRows) {
    $sStr = [string]$r['Serial']
    if ($sStr -match '^\d+$') {
      if (-not $maxSerial -or ([long]$sStr -gt [long]$maxSerial)) {
        $maxSerial = $sStr
      }
    }
  }

  Write-JsonResult @{
    ok = $true
    mode = 'export'
    bitness = $bitness
    provider = $usedProvider
    lastRadifSerial = $maxSerial
    hasMore = ($radifRows.Count -ge $MaxRadifRows)
    sanad = $sanadRows
    radif = $radifRows
    tafsili = $tafsiliRows
    inventory = $inventoryRows
    units = $unitRows
  }
} finally {
  if ($null -ne $conn) {
    $conn.Close()
    $conn.Dispose()
  }
}
