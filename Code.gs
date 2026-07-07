// ============================================================
// MORNING DASHBOARD — Code.gs
// ============================================================

var CONFIG = {
  // Kept for potential future use
  openWeatherKey: '21601e2f730ca3eba84769c78ff5cc3c',

  geminiKey: 'AIzaSyBxN-9JKHPifXeqCTjN8opVwStLOT7USPc',
  geminiModel: 'gemini-2.5-flash',

  lat: 39.9651,
  lon: -75.1759,
  timezone: 'America/New_York',

  // Kept for reference
  usdaApiKey: 'oK/SXE39wQiGrsv85MizLwO8/vMOLgvP',
  reportId: '2319',

};

// ============================================================
// PAGE RENDER — just reads cache, never fetches
// ============================================================

function doGet() {
  var props = PropertiesService.getScriptProperties();
  var tpl = HtmlService.createTemplateFromFile('index');
  tpl.weather  = props.getProperty('BLOCK_WEATHER')   || '<p class="stale">Weather not yet available.</p>';
  tpl.news     = props.getProperty('BLOCK_NEWS')      || '<p class="stale">News not yet available.</p>';
  tpl.iran     = props.getProperty('BLOCK_IRAN')      || '<p class="stale">Iran summary not yet available.</p>';
  tpl.bears    = props.getProperty('BLOCK_BEARS')     || '<p class="stale">Bears headlines not yet available.</p>';
  tpl.almanac  = props.getProperty('BLOCK_ALMANAC')   || '<p class="stale">Almanac not yet available.</p>';
  tpl.market   = props.getProperty('BLOCK_MARKET')    || '<p class="stale">Market report not yet available.</p>';
  tpl.reddit   = props.getProperty('BLOCK_REDDIT')    || '<p class="stale">Reddit not yet available.</p>';
  tpl.updated  = props.getProperty('LAST_UPDATED')    || 'Never';
  return tpl.evaluate().setTitle('Morning').setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// ============================================================
// CREATE TRIGGERS — run once manually, never again
// ============================================================

function createTriggers() {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    ScriptApp.deleteTrigger(t);
  });

  // Midnight: almanac, bears
  ScriptApp.newTrigger('runMidnightTasks')
    .timeBased().atHour(0).everyDays(1).create();

  // 4:00am: market alone — slow block gets its own 6-minute window
  ScriptApp.newTrigger('runMarketOnly')
    .timeBased().atHour(4).everyDays(1).create();

  // 4:45am: everything fast
  ScriptApp.newTrigger('runMorningTasks')
    .timeBased().atHour(4).nearMinute(45).everyDays(1).create();

  Logger.log('Triggers created successfully.');
}

// ============================================================
// TRIGGERS
// ============================================================

function runMidnightTasks() {
  safeRun('BLOCK_ALMANAC',  runAlmanac);
  safeRun('BLOCK_BEARS',    runBears);
}

function runMarketOnly() {
  safeRun('BLOCK_MARKET', runMarket);
}

function runMorningTasks() {
  safeRun('BLOCK_WEATHER', runWeather);
  safeRun('BLOCK_NEWS',    runNews);
  safeRun('BLOCK_IRAN',    runIranSummary);
  safeRun('BLOCK_REDDIT',  runReddit);
  PropertiesService.getScriptProperties().setProperty(
    'LAST_UPDATED',
    Utilities.formatDate(new Date(), CONFIG.timezone, 'MMM d, yyyy h:mm a')
  );
}

function safeRun(key, fn) {
  try {
    var result = fn();
    if (result) {
      PropertiesService.getScriptProperties().setProperty(key, result);
    }
  } catch(e) {
    Logger.log('Block failed [' + key + ']: ' + e.message);
  }
}

// ============================================================
// WEATHER — Open-Meteo (free, no key needed)
// ============================================================

function runWeather() {
  var url = 'https://api.open-meteo.com/v1/forecast'
    + '?latitude=' + CONFIG.lat
    + '&longitude=' + CONFIG.lon
    + '&hourly=temperature_2m,weathercode'
    + '&temperature_unit=fahrenheit'
    + '&timezone=' + encodeURIComponent(CONFIG.timezone)
    + '&forecast_days=1';

  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('Weather fetch failed');

  var data = JSON.parse(res.getContentText());
  var hours = data.hourly.time;
  var temps = data.hourly.temperature_2m;
  var codes = data.hourly.weathercode;

  var now = new Date();
  var currentHour = now.getHours();

  var html = '<h2 class="block-title">Weather</h2><div class="weather-row">';
  var shown = 0;
  for (var i = 0; i < hours.length && shown < 8; i++) {
    var h = parseInt(hours[i].split('T')[1].split(':')[0]);
    if (h >= currentHour) {
      var label = h === 0 ? '12am' : h < 12 ? h + 'am' : h === 12 ? '12pm' : (h - 12) + 'pm';
      var temp = Math.round(temps[i]);
      var icon = weatherIcon(codes[i]);
      html += '<div class="weather-slot">'
        + '<span class="wtime">' + label + '</span>'
        + '<span class="wicon">' + icon + '</span>'
        + '<span class="wtemp">' + temp + '°</span>'
        + '</div>';
      shown++;
    }
  }
  html += '</div>';
  return html;
}

function weatherIcon(code) {
  if (code === 0) return '☀️';
  if (code <= 2) return '⛅';
  if (code <= 3) return '☁️';
  if (code <= 49) return '🌫️';
  if (code <= 67) return '🌧️';
  if (code <= 77) return '❄️';
  if (code <= 82) return '🌦️';
  if (code <= 99) return '⛈️';
  return '🌡️';
}

// ============================================================
// NEWS — Reddit + RSS hybrid with deduplication
// ============================================================

var RSS_SOURCES = [
  { name: 'BBC',          rss: 'http://feeds.bbci.co.uk/news/rss.xml' },
  { name: 'NPR',          rss: 'https://feeds.npr.org/1003/rss.xml' },
  { name: 'NBC Philly',   rss: 'https://www.nbcphiladelphia.com/feed/' },
  { name: 'Philly Mag',   rss: 'https://www.phillymag.com/feed/' },
  { name: 'Philly Voice', rss: 'https://www.phillyvoice.com/rss/' },
  { name: 'Our Philly',   rss: 'https://ourphilly.org/feed/' }
];

var REDDIT_NEWS = ['news', 'worldnews', 'underreportednews'];

// Drop headline if it shares 5+ consecutive words with an already-seen title
function isDuplicate(title, seen) {
  var words = title.toLowerCase().split(/\s+/);
  if (words.length < 5) return false;
  for (var i = 0; i < seen.length; i++) {
    var seenStr = seen[i].toLowerCase();
    for (var j = 0; j <= words.length - 5; j++) {
      var phrase = words.slice(j, j + 5).join(' ');
      if (seenStr.indexOf(phrase) !== -1) return true;
    }
  }
  return false;
}

function fetchAllHeadlines() {
  var allItems   = [];
  var seenTitles = [];

  // Reddit first — fast and reliable
  REDDIT_NEWS.forEach(function(sub) {
    try {
      var res = UrlFetchApp.fetch('https://www.reddit.com/r/' + sub + '.json?limit=8', {
        muteHttpExceptions: true,
        headers: { 'User-Agent': 'MorningDashboard/1.0' }
      });
      if (res.getResponseCode() !== 200) return;
      var data = JSON.parse(res.getContentText());
      data.data.children.forEach(function(post) {
        var title = post.data.title.trim();
        var url   = 'https://www.reddit.com' + post.data.permalink;
        if (!isDuplicate(title, seenTitles)) {
          allItems.push({ source: 'r/' + sub, title: title, link: url });
          seenTitles.push(title);
        }
      });
    } catch(e) {
      Logger.log('Reddit news failed [' + sub + ']: ' + e.message);
    }
  });

  // RSS sources
  RSS_SOURCES.forEach(function(source) {
    try {
      var res = UrlFetchApp.fetch(source.rss, { muteHttpExceptions: true });
      if (res.getResponseCode() !== 200) return;
      var xml   = res.getContentText();
      var items = xml.split('<item>').slice(1);
      var count = 0;
      items.forEach(function(item) {
        if (count >= 5) return;
        var titleMatch = item.match(/<title>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?<\/title>/);
        var linkMatch  = item.match(/<link>(.*?)<\/link>/) || item.match(/<guid[^>]*isPermaLink="true">(https?[^<]+)<\/guid>/);
        if (!titleMatch) return;
        var title = titleMatch[1].trim();
        var link  = linkMatch ? linkMatch[1].trim() : '';
        if (title && title !== source.name && !isDuplicate(title, seenTitles)) {
          allItems.push({ source: source.name, title: title, link: link });
          seenTitles.push(title);
          count++;
        }
      });
    } catch(e) {
      Logger.log('RSS failed [' + source.name + ']: ' + e.message);
    }
  });

  return allItems;
}

function runNews() {
  var allItems = fetchAllHeadlines();
  if (allItems.length === 0) throw new Error('No headlines fetched');

  var html = '<h2 class="block-title">Headlines</h2><ul class="headline-list">';
  allItems.forEach(function(item) {
    var label = '<span class="news-source">' + item.source + '</span> ';
    if (item.link) {
      html += '<li>' + label + '<a href="' + item.link + '" target="_blank">' + item.title + '</a></li>';
    } else {
      html += '<li>' + label + item.title + '</li>';
    }
  });
  html += '</ul>';
  return html;
}

// ============================================================
// IRAN SUMMARY
// ============================================================

function runIranSummary() {
  var allItems   = fetchAllHeadlines();
  var headlines  = allItems.map(function(i) { return i.title; });

  var prompt = 'Based only on these real news headlines, write a 3-sentence summary of the current situation '
    + 'regarding the Iran conflict or war. If there are no relevant headlines, say "No Iran-related headlines found today."\n\n'
    + 'Headlines:\n' + headlines.join('\n');

  var summary = callGemini(prompt);
  if (!summary) throw new Error('Gemini returned nothing for Iran summary');
  return '<h2 class="block-title">Iran — Last 12 Hours</h2><p>' + summary + '</p>';
}

// ============================================================
// BEARS — ESPN RSS filtered for Bears
// ============================================================

function runBears() {
  var res = UrlFetchApp.fetch('https://www.espn.com/espn/rss/nfl/news', { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('ESPN RSS failed');

  var xml = res.getContentText();
  var items = xml.split('<item>').slice(1);
  var bearsItems = [];

  items.forEach(function(item) {
    var titleMatch = item.match(/<title>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?<\/title>/);
    var linkMatch  = item.match(/<link>(.*?)<\/link>/);
    var descMatch  = item.match(/<description>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?<\/description>/);
    if (!titleMatch) return;
    var title = titleMatch[1].trim();
    var link  = linkMatch ? linkMatch[1].trim() : '';
    var desc  = descMatch ? descMatch[1].trim() : '';
    if (/bears/i.test(title) || /bears/i.test(desc) || /chicago/i.test(title)) {
      bearsItems.push({ title: title, link: link });
    }
  });

  if (bearsItems.length === 0) {
    items.slice(0, 5).forEach(function(item) {
      var titleMatch = item.match(/<title>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?<\/title>/);
      var linkMatch  = item.match(/<link>(.*?)<\/link>/);
      if (titleMatch) bearsItems.push({ title: titleMatch[1].trim() + ' [NFL]', link: linkMatch ? linkMatch[1].trim() : '' });
    });
  }

  var html = '<h2 class="block-title">Chicago Bears</h2><ul class="headline-list">';
  bearsItems.slice(0, 8).forEach(function(item) {
    if (item.link) {
      html += '<li><a href="' + item.link + '" target="_blank">' + item.title + '</a></li>';
    } else {
      html += '<li>' + item.title + '</li>';
    }
  });
  html += '</ul>';
  return html;
}

// ============================================================
// ALMANAC — Farmers Almanac scrape
// ============================================================

function runAlmanac() {
  var dateStr   = Utilities.formatDate(new Date(), CONFIG.timezone, 'MMMM-d-yyyy').toLowerCase();
  var dateLabel = Utilities.formatDate(new Date(), CONFIG.timezone, 'MMMM d');
  var urls = [
    'https://www.farmersalmanac.com/calendar/best-days/' + dateStr,
    'https://www.farmersalmanac.com/best-days/' + dateStr,
    'https://www.farmersalmanac.com/astronomy/moon-phases'
  ];

  var text = '';
  for (var i = 0; i < urls.length; i++) {
    try {
      var res = UrlFetchApp.fetch(urls[i], { muteHttpExceptions: true });
      if (res.getResponseCode() === 200) {
        var html = res.getContentText();
        var bodyStart = html.indexOf('<main');
        var bodyEnd   = html.indexOf('</main>');
        if (bodyStart > -1 && bodyEnd > -1) {
          text = html.substring(bodyStart, bodyEnd).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').substring(0, 4000);
        } else {
          text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').substring(0, 4000);
        }
        if (text.length > 200) break;
      }
    } catch(e) {}
  }

  var prompt = 'From this Farmers Almanac page text for ' + dateLabel + ', extract 4-6 useful facts. '
    + 'Include: moon phase, sunrise/sunset times, best days for planting or fishing, weather folklore, or notable astronomical events. '
    + 'If the text does not contain enough info, use your general knowledge for ' + dateLabel + ' in Philadelphia PA. '
    + 'Format as a plain HTML unordered list (<ul><li>...</li></ul>). No preamble.\n\n' + text;

  var result = callGemini(prompt);
  if (!result) throw new Error('Gemini returned nothing for almanac');
  return '<h2 class="block-title">Farmers Almanac — ' + dateLabel + '</h2>' + result;
}

// ============================================================
// MARKET — Philadelphia Produce Market
// Fetches PDF daily, parses signals, stores Wed/Thu/Fri data,
// displays weighted green/yellow/red per item. No Gemini needed.
// Weights: Fri=3, Thu=2, Wed=1. Green/Red threshold: score >= 4
// ============================================================

function runMarket() {
  var props     = PropertiesService.getScriptProperties();
  var now       = new Date();
  var dayOfWeek = Utilities.formatDate(now, CONFIG.timezone, 'EEEE');
  var dateKey   = Utilities.formatDate(now, CONFIG.timezone, 'yyyy-MM-dd');
  var dateLabel = Utilities.formatDate(now, CONFIG.timezone, 'MMM d');

  // Only run on weekdays
  if (dayOfWeek === 'Saturday' || dayOfWeek === 'Sunday') {
    return props.getProperty('BLOCK_MARKET') || null;
  }

  // --- Step 1: Fetch the report page to find the latest PDF URL ---
  var pageRes = UrlFetchApp.fetch('https://mymarketnews.ams.usda.gov/viewReport/' + CONFIG.reportId, { muteHttpExceptions: true });
  if (pageRes.getResponseCode() !== 200) throw new Error('Market page fetch failed');

  var pageHtml = pageRes.getContentText();
  var pdfMatch = pageHtml.match(/href="([^"]*filerepo[^"]*\.pdf)"/i)
               || pageHtml.match(/href="([^"]*\.pdf)"/i);
  if (!pdfMatch) throw new Error('No PDF link found');

  var pdfUrl = pdfMatch[1];
  if (pdfUrl.indexOf('http') !== 0) pdfUrl = 'https://mymarketnews.ams.usda.gov' + pdfUrl;

  // --- Step 2: Fetch PDF and extract raw text ---
  var pdfRes = UrlFetchApp.fetch(pdfUrl, { muteHttpExceptions: true });
  if (pdfRes.getResponseCode() !== 200) throw new Error('PDF fetch failed');

  var pdfText = extractPdfText(pdfRes.getContentText('ISO-8859-1'));
  if (!pdfText || pdfText.length < 100) throw new Error('PDF text extraction yielded nothing');

  // --- Step 3: Parse signals from text ---
  var todaySignals = parsePdfSignals(pdfText);

  // --- Step 4: Store today's signals ---
  props.setProperty('MARKET_SIGNALS_' + dateKey, JSON.stringify(todaySignals));

  // --- Step 5: Load Wed/Thu/Fri signals and score ---
  var weights = { 'Friday': 3, 'Thursday': 2, 'Wednesday': 1 };
  var scores  = {}; // item -> { lower: n, higher: n }

  // Find the 3 most recent weekdays that have stored data
  var daysChecked = 0;
  var checkDate   = new Date(now.getTime());
  while (daysChecked < 7) {
    var checkDay = Utilities.formatDate(checkDate, CONFIG.timezone, 'EEEE');
    var checkKey = Utilities.formatDate(checkDate, CONFIG.timezone, 'yyyy-MM-dd');
    if (checkDay !== 'Saturday' && checkDay !== 'Sunday') {
      var weight = weights[checkDay] || 1;
      var stored = props.getProperty('MARKET_SIGNALS_' + checkKey);
      if (stored) {
        try {
          var signals = JSON.parse(stored);
          Object.keys(signals).forEach(function(item) {
            if (!scores[item]) scores[item] = { lower: 0, higher: 0, days: 0 };
            scores[item].days++;
            if (signals[item] === 'LOWER') scores[item].lower += weight;
            if (signals[item] === 'HIGHER') scores[item].higher += weight;
          });
        } catch(e) {}
      }
      daysChecked++;
      if (daysChecked >= 3) break;
    }
    checkDate = new Date(checkDate.getTime() - 24 * 60 * 60 * 1000);
  }

  // --- Step 6: Build display HTML ---
  var greenItems  = [];
  var redItems    = [];
  var yellowItems = [];

  Object.keys(scores).forEach(function(item) {
    var s = scores[item];
    if (s.days < 2) return; // need at least 2 days of data
    if (s.lower >= 4)       greenItems.push(item);
    else if (s.higher >= 4) redItems.push(item);
    else if (s.lower >= 2 || s.higher >= 2) yellowItems.push(item);
  });

  if (greenItems.length === 0 && redItems.length === 0 && yellowItems.length === 0) {
    return '<h2 class="block-title">Philly Produce Market — ' + dateLabel + '</h2>'
      + '<p class="stale">Not enough data yet — check back Thursday or Friday.</p>';
  }

  var html = '<h2 class="block-title">Philly Produce Market — ' + dateLabel + '</h2>';

  if (greenItems.length > 0) {
    html += '<p class="market-label green-label">🟢 Prices Trending Down</p><ul class="headline-list">';
    greenItems.sort().forEach(function(i) { html += '<li>' + i + '</li>'; });
    html += '</ul>';
  }
  if (redItems.length > 0) {
    html += '<p class="market-label red-label">🔴 Prices Trending Up</p><ul class="headline-list">';
    redItems.sort().forEach(function(i) { html += '<li>' + i + '</li>'; });
    html += '</ul>';
  }
  if (yellowItems.length > 0) {
    html += '<p class="market-label yellow-label">🟡 Mixed Signal</p><ul class="headline-list">';
    yellowItems.sort().forEach(function(i) { html += '<li>' + i + '</li>'; });
    html += '</ul>';
  }

  return html;
}

// Extract readable text from PDF binary
function extractPdfText(pdfBytes) {
  // Clean to printable ASCII
  var cleaned = pdfBytes.replace(/[^\x20-\x7E\n\r]/g, ' ').replace(/[ \t]+/g, ' ');

  // Try to find --- item pattern directly
  var re = /---[A-Z]/;
  if (re.test(cleaned)) return cleaned;

  // Fallback: extract text from PDF string literals (text inside parentheses in PDF stream)
  var chunks = [];
  var streamRe = /stream([\s\S]*?)endstream/g;
  var sm;
  while ((sm = streamRe.exec(pdfBytes)) !== null) {
    var streamContent = sm[1];
    // Extract text between parentheses — PDF text operators
    var txtRe = /\(([^\)]{2,100})\)/g;
    var tm;
    while ((tm = txtRe.exec(streamContent)) !== null) {
      var t = tm[1].replace(/[^\x20-\x7E]/g, '').trim();
      if (t.length > 2) chunks.push(t);
    }
  }

  var joined = chunks.join(' ');
  // Reconstruct --- item pattern from joined chunks
  return joined || cleaned.substring(0, 10000);
}

// Parse the PDF text and return { itemName: 'LOWER'|'HIGHER'|'STEADY' }
function parsePdfSignals(text) {
  var signals = {};
  // Match each item block: starts with --- and item name, ends before next ---
  var itemPattern = /---([A-Z][A-Z\s,()\/]+?):\s*([\s\S]*?)(?=---|$)/g;
  var m;
  while ((m = itemPattern.exec(text)) !== null) {
    var rawName = m[1].trim();
    var body    = m[2].toUpperCase();

    // Clean up item name — take first meaningful part
    var name = rawName.split(',')[0].trim();
    if (name.length < 2 || name.length > 40) continue;

    // Determine signal — look for unambiguous market-wide trend
    // Ignore origin-specific mixed signals like "TEXAS LOWER, CALIFORNIA HIGHER"
    var lowerCount  = (body.match(/MARKET\s+LOWER|OFFERINGS\s+HEAVY/g) || []).length;
    var higherCount = (body.match(/MARKET\s+HIGHER|OFFERINGS\s+LIGHT/g) || []).length;
    var mixedOrigin = /MARKET\s+[A-Z]+\s+LOWER.*MARKET\s+[A-Z]+\s+HIGHER|MARKET\s+[A-Z]+\s+HIGHER.*MARKET\s+[A-Z]+\s+LOWER/.test(body);

    if (mixedOrigin) continue; // skip mixed-origin items
    if (lowerCount > 0 && higherCount === 0) signals[name] = 'LOWER';
    else if (higherCount > 0 && lowerCount === 0) signals[name] = 'HIGHER';
    // else STEADY — don't store, no signal
  }
  return signals;
}

// ============================================================
// REDDIT — r/philadelphia and r/philly
// ============================================================

function runReddit() {
  var subreddits = ['philadelphia', 'philly'];
  var html = '<h2 class="block-title">Reddit</h2>';

  subreddits.forEach(function(sub) {
    try {
      var res = UrlFetchApp.fetch('https://www.reddit.com/r/' + sub + '.json?limit=6', {
        muteHttpExceptions: true,
        headers: { 'User-Agent': 'MorningDashboard/1.0' }
      });
      if (res.getResponseCode() !== 200) return;
      var data = JSON.parse(res.getContentText());
      var posts = data.data.children;
      html += '<p class="reddit-sub">r/' + sub + '</p><ul class="headline-list">';
      posts.forEach(function(post) {
        var p   = post.data;
        var url = 'https://www.reddit.com' + p.permalink;
        html += '<li><a href="' + url + '" target="_blank">' + p.title + '</a></li>';
      });
      html += '</ul>';
    } catch(e) {
      Logger.log('Reddit failed [' + sub + ']: ' + e.message);
    }
  });

  return html;
}

// ============================================================
// GEMINI HELPER
// ============================================================

function callGemini(prompt) {
  var url = 'https://generativelanguage.googleapis.com/v1beta/models/'
    + CONFIG.geminiModel + ':generateContent?key=' + CONFIG.geminiKey;

  var payload = JSON.stringify({
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { maxOutputTokens: 2048 }
  });

  var res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    payload: payload,
    muteHttpExceptions: true
  });

  if (res.getResponseCode() !== 200) {
    Logger.log('Gemini error: ' + res.getContentText());
    return null;
  }

  var data = JSON.parse(res.getContentText());
  if (!data.candidates || !data.candidates[0]) return null;
  return data.candidates[0].content.parts[0].text;
}

// ============================================================
// MANUAL TEST HELPERS
// ============================================================

function runAllNow() {
  runMidnightTasks();
  runMorningTasks();
}

function testWeather()  { safeRun('BLOCK_WEATHER',  runWeather);  Logger.log(PropertiesService.getScriptProperties().getProperty('BLOCK_WEATHER')); }
function testNews()     { safeRun('BLOCK_NEWS',     runNews);     Logger.log(PropertiesService.getScriptProperties().getProperty('BLOCK_NEWS')); }
function testIran()     { safeRun('BLOCK_IRAN',     runIranSummary); Logger.log(PropertiesService.getScriptProperties().getProperty('BLOCK_IRAN')); }
function testBears()    { safeRun('BLOCK_BEARS',    runBears);    Logger.log(PropertiesService.getScriptProperties().getProperty('BLOCK_BEARS')); }
function testAlmanac()  { safeRun('BLOCK_ALMANAC',  runAlmanac);  Logger.log(PropertiesService.getScriptProperties().getProperty('BLOCK_ALMANAC')); }
function testMarket()   { safeRun('BLOCK_MARKET',   runMarket);   Logger.log(PropertiesService.getScriptProperties().getProperty('BLOCK_MARKET')); }
function testReddit()   { safeRun('BLOCK_REDDIT',   runReddit);   Logger.log(PropertiesService.getScriptProperties().getProperty('BLOCK_REDDIT')); }
