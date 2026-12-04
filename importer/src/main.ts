import { ChangeDetectionStrategy, Component } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { TerrainImporter } from './terrain/terrainImporter';

/**
 * The terrain importer app: pick an area on the map and bake it into
 * assets/terrain, or delete or merge baked areas. Runs inside the Tauri
 * shell (importer/src-tauri), talking to tools/importer_server.ts.
 */
@Component({
    selector: 'rfs-importer-app',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [TerrainImporter],
    host: { class: 'box-border flex h-screen flex-col p-4' },
    template: `
<h1 class="m-0 mb-1 text-xl font-medium">Terrain importer</h1>
<p class="m-0 mb-3 text-sm opacity-70">
    Bakes into this checkout's assets/terrain. Reload the game afterwards to fly the new area.
</p>
<rfs-terrain-importer />
`,
})
class ImporterApp {}

bootstrapApplication(ImporterApp).catch(err => console.error(err));
