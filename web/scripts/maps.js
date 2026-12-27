// Generates the public map viewer from the map files each game keeps in its docs
// submodule, at source/docs/<slug>/_maps/*.json (formats mapper/1 and worldmap/1, copied
// there by `npm run maps:sync`), next to a config.json with the game title:
//   /maps/                        games that have maps
//   /maps/<slug>/                 maps of one game
//   /maps/<slug>/<map>/           the viewer
//   /maps/<slug>/<map>/map.json   the map, fetched by the viewer
//   /maps/<slug>/world/           the world map viewer
//   /maps/<slug>/world/<z>.json   one level of the world map, fetched by the viewer
// The folder starts with _ so hexo neither renders nor copies it.
const { existsSync, readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');

const FORMAT = 'mapper/1';
const WORLD_FORMAT = 'worldmap/1';
const PREVIEW_ROWS = 24;
const PREVIEW_COLUMNS = 64;
const CONFIG = 'config.json';

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

// { games: { slug: { file: mapData } }, worlds: { slug: [level] }, config: { slug: {...} } }
// from source/docs/<slug>/_maps/
const collect = () => {
  const docs = join(hexo.source_dir, 'docs');
  const games = {};
  const worlds = {};
  const config = {};
  if (!existsSync(docs)) return { games, worlds, config };
  readdirSync(docs).forEach((slug) => {
    const dir = join(docs, slug, '_maps');
    if (!existsSync(dir)) return;
    readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .forEach((name) => {
        const map = readJson(join(dir, name));
        if (name === CONFIG) {
          config[slug] = map;
          return;
        }
        if (map && map.format === WORLD_FORMAT) {
          worlds[slug] = worlds[slug] || [];
          worlds[slug].push(map);
          return;
        }
        if (!map || map.format !== FORMAT) {
          hexo.log.warn(`maps: docs/${slug}/_maps/${name} is not a ${FORMAT} file, skipped`);
          return;
        }
        games[slug] = games[slug] || {};
        games[slug][name.slice(0, -'.json'.length)] = map;
      });
  });
  return { games, worlds, config };
};

// area path -> file of the map that holds locations of that area
const indexAreas = (maps) => {
  const byArea = {};
  Object.keys(maps).forEach((file) => {
    maps[file].locations.forEach((l) => {
      if (!byArea[l.area]) byArea[l.area] = file;
    });
  });
  return byArea;
};

// adds to every external exit the map and location it leads to, when a map has them
const resolveExternal = (file, maps, byArea) => {
  const map = maps[file];
  const external = (map.external || []).map((e) => {
    const target = byArea[e.area];
    if (!target) return { ...e };
    const dest = maps[target].locations.find(
      (l) => l.area === e.area && (l.id === e.to || l.id.endsWith('/' + e.to)),
    );
    return {
      ...e,
      target: { map: target, name: maps[target].name || target, id: dest ? dest.id : null },
    };
  });
  return { ...map, external };
};

const plain = (s) =>
  String(s)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

// a level as rows of coloured runs, cut around its middle, for the list of maps to show
const worldPreview = (level) => {
  const height = Math.min(level.rows_count, PREVIEW_ROWS);
  const width = Math.min(level.columns, PREVIEW_COLUMNS);
  const top = Math.floor((level.rows_count - height) / 2);
  const left = Math.floor((level.columns - width) / 2);
  return level.rows.slice(top, top + height).map((row) => {
    const glyphs = Array.from(row.text);
    const styles = new Array(glyphs.length).fill(0);
    row.runs.forEach(([first, length, style]) => styles.fill(style, first, first + length));
    const runs = [];
    for (let c = left; c < left + width; c++) {
      const { colour, bold } = level.styles[styles[c]];
      const color = level.palette[colour] || '';
      const last = runs[runs.length - 1];
      if (last && last.color === color && last.bold === !!bold) last.text += glyphs[c];
      else runs.push({ text: glyphs[c], color, bold: !!bold });
    }
    return runs;
  });
};

// the routes of a game's world map; every name that matches a map links to it
const worldRoutes = (slug, title, levels, maps) => {
  const base = `maps/${slug}/world/`;
  const byName = {};
  Object.keys(maps).forEach((file) => {
    byName[plain(maps[file].name || file)] = file;
  });
  const routes = [];
  const meta = [...levels]
    .sort((a, b) => b.z - a.z)
    .map((level) => {
      const labels = level.labels.map((l) => {
        const file = byName[plain(l.text)];
        return file ? { ...l, url: `/maps/${slug}/${file}/` } : l;
      });
      const json = JSON.stringify({ ...level, labels });
      const version = createHash('sha1').update(json).digest('hex').slice(0, 10);
      routes.push({ path: `${base}${level.z}.json`, data: json });
      return { z: level.z, url: `/${base}${level.z}.json?v=${version}` };
    });
  routes.push({
    path: base,
    layout: 'worldmap',
    data: {
      title: `World map of ${title}`,
      map_name: 'World map',
      game_title: title,
      game_url: `/maps/${slug}/`,
      levels: meta,
      generated:
        levels
          .map((l) => l.generated)
          .sort()
          .pop() || '',
    },
  });
  return routes;
};

hexo.extend.generator.register('maps', function () {
  const { games, worlds, config } = collect();
  const routes = [];
  const gameList = [];

  Object.keys(games)
    .sort()
    .forEach((slug) => {
      const maps = games[slug];
      const byArea = indexAreas(maps);
      const title = (config[slug] && config[slug].title) || slug;
      const entries = [];
      let world = null;

      Object.keys(maps)
        .sort()
        .forEach((file) => {
          const map = maps[file];
          const base = `maps/${slug}/${file}/`;
          const raw = map.name || file;
          const name = raw.charAt(0).toUpperCase() + raw.slice(1);
          entries.push({
            name,
            url: `/${base}`,
            locations: map.locations.length,
            levels: map.levels.length,
            areas: map.areas.length,
          });

          const json = JSON.stringify(resolveExternal(file, maps, byArea));
          // the viewer asks for map.json?v=<hash of its content>, so a browser never
          // keeps an old map once it changes
          const version = createHash('sha1').update(json).digest('hex').slice(0, 10);
          routes.push({
            path: base + 'map.json',
            data: json,
          });
          routes.push({
            path: base,
            layout: 'map',
            data: {
              title: `Map of ${name}`,
              map_name: name,
              game_title: title,
              game_url: `/maps/${slug}/`,
              json_url: `/${base}map.json?v=${version}`,
              base_url: `/${base}`,
              generated: map.generated || '',
            },
          });
        });

      gameList.push({ name: title, url: `/maps/${slug}/`, maps: entries.length });
      if (worlds[slug]) {
        routes.push(...worldRoutes(slug, title, worlds[slug], maps));
        world = {
          url: `/maps/${slug}/world/`,
          levels: worlds[slug].length,
          preview: worldPreview(worlds[slug].find((l) => l.z === 0) || worlds[slug][0]),
        };
      }
      routes.push({
        path: `maps/${slug}/`,
        layout: 'maps-index',
        data: {
          title: `Maps of ${title}`,
          parent: { name: 'Maps', url: '/maps/' },
          entries,
          world,
        },
      });
    });

  if (gameList.length) {
    routes.push({
      path: 'maps/',
      layout: 'maps-index',
      data: { title: 'Maps', entries: gameList, games: true },
    });
  }

  return routes;
});
