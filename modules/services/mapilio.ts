/* eslint-disable @typescript-eslint/no-this-alias */
import { dispatch as d3_dispatch } from 'd3-dispatch';
import type { Feature, LineString, Point } from 'geojson';
import { deepEqual } from 'fast-equals';
import { PbfReader } from 'pbf';
import RBush from 'rbush';
import type { CoreOptions } from '@mapilio/viewer/core';
import { VectorTile } from '@mapbox/vector-tile';

import { t } from '../core/localizer';
import { utilRebind, utilTiler, utilUniqueDomId } from '../util';
import type { Tile } from '../util/tiler';
import { geoExtent } from '../geo';
import type { Vec2 } from '../geo/vector';
import type { Projection } from '../geo/raw_mercator';
import { mapilioPhotoFrame, type MapilioPhoto, type MapilioPhotoFrame } from './mapilio_photo';
import { services } from './';
import { searchLimited, type WithBbox } from '../util/partition';
import { localeDateString } from '../util/date';
import type { coreContext } from '../core';
import { patchHash } from '../behavior';

const apiUrl = 'https://end.mapilio.com';
const baseTileUrl = 'https://geo.mapilio.com/geoserver/gwc/service/wmts?REQUEST=GetTile&SERVICE=WMTS&VERSION=1.0.0&LAYER=mapilio:';
const pointLayer = 'map_points';
const lineLayer = 'map_roads_line';
const tileStyle = '&STYLE=&TILEMATRIX=EPSG:900913:{z}&TILEMATRIXSET=EPSG:900913&FORMAT=application/vnd.mapbox-vector-tile&TILECOL={x}&TILEROW={y}';

const minZoom = 14;
const dispatch = d3_dispatch('loadedImages', 'loadedLines', 'viewerChanged');

export interface MapilioImage extends MapilioPhoto {
    service: 'photo';
    loc: Vec2;
    capture_time: string;
    capture_time_parsed: Date;
    created_by_id: string;
    sequence_id: string;
}

export type RawMapilioSequence = Feature<LineString, {
    id: string;
    sequence_uuid: string;
    capture_time: string;
}>;

type RawFeature = Feature<Point, {
    id: string;
    sequence_uuid: string;
    capture_time: string;
    created_by_id: string;
    filename: string;
    uploaded_hash: string;
    resolution?: string;
    heading: number;
}>;

let _activeImage: {
    id: string;
    sequence_id: string;
} | null;
let _cache: {
    images: {
        rtree: RBush<WithBbox<MapilioImage>>;
        forImageId: {
            [imageId: string]: MapilioImage;
        };
    },
    sequences: {
        rtree: RBush<RawMapilioSequence>;
        lineString: {
            [sequenceId: string]: RawMapilioSequence[];
        };
    };
    users: {
        [userId: string]: Promise<string>;
    };
    requests: {
        loaded: {
            [tileId: string]: boolean;
        };
        inflight: {
            [tileId: string]: AbortController;
        };
    };
};
let _loadViewerPromise: Promise<void> | null;
let _photoFrame: MapilioPhotoFrame | undefined;
let _quality: CoreOptions['quality'] = 'auto';
let _isHD = true;

type Which = 'line' | 'images';

// Load all data for the specified type from Mapilio vector tiles
function loadTiles(which: Which, url: string, maxZoom: number, projection: Projection) {
    const tiler = utilTiler().zoomExtent([minZoom, maxZoom]).skipNullIsland(true);
    const tiles = tiler.getTiles(projection);

    tiles.forEach(function(tile) {
        loadTile(which, url, tile);
    });
}


// Load all data for the specified type from one vector tile
function loadTile(which: Which, url: string, tile: Tile) {
    const cache = _cache.requests;
    const tileId = `${tile.id}-${which}`;
    if (cache.loaded[tileId] || cache.inflight[tileId]) return;
    const controller = new AbortController();
    cache.inflight[tileId] = controller;
    const requestUrl = url
        .replace('{x}', String(tile.xyz[0]))
        .replace('{y}', String(tile.xyz[1]))
        .replace('{z}', String(tile.xyz[2]));

    fetch(requestUrl, { signal: controller.signal })
        .then(function(response) {
            if (!response.ok) {
                throw new Error(response.status + ' ' + response.statusText);
            }
            cache.loaded[tileId] = true;
            delete cache.inflight[tileId];
            return response.arrayBuffer();
        })
        .then(function(data) {
            if (data.byteLength === 0) {
                throw new Error('No Data');
            }

            loadTileDataToCache(data, tile);

            if (which === 'images') {
                dispatch.call('loadedImages');
            } else {
                dispatch.call('loadedLines');
            }
        })
        .catch(function (e) {
            if (e.message === 'No Data') {
                cache.loaded[tileId] = true;
            } else {
                console.error(e);
            }
        });
}


// Load the data from the vector tile into cache
function loadTileDataToCache(data: ArrayBuffer, tile: Tile) {
    const vectorTile = new VectorTile(new PbfReader(data));
    if (Object.hasOwn(vectorTile.layers, pointLayer)) {
        const features = [];
        const cache = _cache.images;
        const layer = vectorTile.layers[pointLayer];

        for (let i = 0; i < layer.length; i++) {
            const feature = layer.feature(i).toGeoJSON(tile.xyz[0], tile.xyz[1], tile.xyz[2]) as RawFeature;
            const loc = feature.geometry.coordinates as Vec2;

            const [width, height] = feature.properties.resolution?.split('x').map(Number) ?? [];
            const isPano = width > 0 && height > 0 ? width === 2 * height : undefined;

            const d: MapilioImage = {
                service: 'photo',
                loc: loc,
                capture_time: feature.properties.capture_time,
                capture_time_parsed: new Date(feature.properties.capture_time),
                created_by_id: feature.properties.created_by_id,
                id: feature.properties.id,
                sequence_id: feature.properties.sequence_uuid,
                hash: feature.properties.uploaded_hash,
                filename: feature.properties.filename,
                heading: feature.properties.heading,
                width: width,
                height: height,
                isPano: isPano
            };
            cache.forImageId[d.id] = d;
            features.push({
                minX: loc[0], minY: loc[1], maxX: loc[0], maxY: loc[1], data: d
            });
        }
        if (cache.rtree) {
            cache.rtree.load(features);
        }
    }

    if (Object.hasOwn(vectorTile.layers, lineLayer)) {
        const cache = _cache.sequences;
        const layer = vectorTile.layers[lineLayer];

        for (let i = 0; i < layer.length; i++) {
            const feature = layer.feature(i).toGeoJSON(tile.xyz[0], tile.xyz[1], tile.xyz[2]) as RawMapilioSequence;
            if (cache.lineString[feature.properties.sequence_uuid]) {
                const cacheEntry = cache.lineString[feature.properties.sequence_uuid];
                if (cacheEntry.some(f => {
                    // for some reason, mapilio sometimes returns a large amount of duplicate
                    // sequence lines, causing very poor performance. this de-duplicates them,
                    // see https://github.com/openstreetmap/iD/issues/10532
                    const cachedCoords = f.geometry.coordinates;
                    const featureCoords = feature.geometry.coordinates;
                    return deepEqual(cachedCoords, featureCoords);
                })) continue;
                cacheEntry.push(feature);
            } else {
                cache.lineString[feature.properties.sequence_uuid] = [feature];
            }
        }
    }

}

function getUsername(userId: string) {
    const cache = _cache.users;
    cache[userId] ??= fetch(apiUrl + `/api/search-user?options[parameters][id]=${userId}`, { method: 'GET' })
        .then(function(response) {
            if (!response.ok) {
                throw new Error(response.status + ' ' + response.statusText);
            }
            return response.json();
        })
        .then(function(data) {
            return data.data[0].username;
        })
        .catch(function(e) {
            delete cache[userId];
            throw e;
        });
    return cache[userId];
}

function getNeighbor(stepBy: -1 | 1): MapilioImage | undefined {
    if (!_activeImage?.sequence_id) return undefined;
    const { id, sequence_id } = _activeImage;

    const images = Object.values(_cache.images.forImageId)
        .filter(d => d.sequence_id === sequence_id)
        .sort((a, b) => +a.capture_time_parsed - +b.capture_time_parsed || +a.id - +b.id);
    const index = images.findIndex(d => d.id === id);
    return index === -1 ? undefined : images[index + stepBy];
}

function updateControls(context: coreContext) {
    const controls = context.container().select('.photoviewer .photo-controls-mapilio');
    const isFirst = !getNeighbor(-1);
    const isLast = !getNeighbor(1);

    controls.select('button.back').property('disabled', isFirst).classed('disabled', isFirst);
    controls.select('button.forward').property('disabled', isLast).classed('disabled', isLast);
}


export default new class {
    event!: Pick<typeof dispatch, 'on'>;

    // Initialize Mapilio
    init() {
        if (!_cache) {
            this.reset();
        }

        this.event = utilRebind(this, dispatch, 'on');
    }

    // Reset cache and state
    reset() {
        if (_cache) {
            Object.values(_cache.requests.inflight).forEach(function(request) { request.abort(); });
        }

        _cache = {
            images: { rtree: new RBush(), forImageId: {} },
            sequences: { rtree: new RBush(), lineString: {} },
            users: {},
            requests: { loaded: {}, inflight: {} }
        };
    }

    // Get visible images
    images(projection: Projection) {
        const limit = 5;
        return searchLimited(limit, projection, _cache.images.rtree);
    }

    cachedImage(imageKey: string | null) {
        return _cache.images.forImageId[imageKey!];
    }


    // Load images in the visible area
    loadImages(projection: Projection) {
        let url = baseTileUrl + pointLayer + tileStyle;
        loadTiles('images', url, 14, projection);
    }

    // Load line in the visible area
    loadLines(projection: Projection) {
        let url = baseTileUrl + lineLayer + tileStyle;
        loadTiles('line', url, 14, projection);
    }

    // Get visible sequences
    sequences(projection: Projection) {
        const viewport = projection.clipExtent();
        const min: Vec2 = [viewport[0][0], viewport[1][1]];
        const max: Vec2 = [viewport[1][0], viewport[0][1]];
        const bbox = geoExtent(projection.invert(min), projection.invert(max)).bbox();
        const sequenceIds: Record<string, true> = {};
        let lineStrings: RawMapilioSequence[] = [];

        _cache.images.rtree.search(bbox)
            .forEach(function(d) {
                if (d.data.sequence_id) {
                    sequenceIds[d.data.sequence_id] = true;
                }
            });

        Object.keys(sequenceIds).forEach(function(sequenceId) {
            if (_cache.sequences.lineString[sequenceId]) {
                lineStrings = lineStrings.concat(_cache.sequences.lineString[sequenceId]);
            }
        });

        return lineStrings;
    }

    // Set the currently visible image
    setActiveImage(image?: MapilioImage) {
        if (image) {
            _activeImage = {
                id: image.id,
                sequence_id: image.sequence_id
            };
        } else {
            _activeImage = null;
        }
    }

    // Get the currently visible image
    getActiveImage() {
        return _activeImage;
    }


    // Update the currently highlighted sequence and selected bubble.
    setStyles(context: coreContext, hovered?: MapilioImage | null) {
        const hoveredImageId = hovered && hovered.id;
        const hoveredSequenceId = hovered && hovered.sequence_id;
        const selectedSequenceId = _activeImage && _activeImage.sequence_id;
        const selectedImageId =  _activeImage && _activeImage.id;

        const markers = context.container().selectAll<SVGElement, MapilioImage>('.layer-mapilio .viewfield-group');
        const sequences = context.container().selectAll<SVGElement, RawFeature>('.layer-mapilio .sequence');

        markers.classed('highlighted', function(d) { return d.id === hoveredImageId; })
            .classed('hovered', function(d) { return d.id === hoveredImageId; })
            .classed('currentView', function(d) { return d.id === selectedImageId; });

        sequences.classed('highlighted', function(d) { return d.properties.sequence_uuid === hoveredSequenceId; })
            .classed('currentView', function(d) { return d.properties.sequence_uuid === selectedSequenceId; });

        context.container().selectAll<SVGPathElement, unknown>('.layer-mapilio .viewfield-group .viewfield')
            .attr('d', viewfieldPath);

        function viewfieldPath(this: SVGPathElement) {
            const d = this.parentNode!.__data__;
            if (d.isPano && d.id !== selectedImageId) {
                return 'M 8,13 m -10,0 a 10,10 0 1,0 20,0 a 10,10 0 1,0 -20,0';
            } else {
                return 'M 6,9 C 8,8.4 8,8.4 10,9 L 16,-2 C 12,-5 4,-5 0,-2 z';
            }
        }

        return this;
    }

    photoFrame() {
        return _photoFrame;
    }

    selectImage(context: coreContext, id: string | null, keepOrientation?: boolean) {
        const d = this.cachedImage(id);

        this.setActiveImage(d);

        let viewer = context.container().select('.photoviewer');
        if (!viewer.empty()) viewer.datum(d);

        this.setStyles(context, null);
        updateControls(context);

        if (!d || !id) return this;

        patchHash({ photo: 'mapilio/' + d.id });

        let wrap = context.container().select<HTMLElement>('.photoviewer .mapilio-wrapper');
        let attribution = wrap.selectAll('.photo-attribution').text('');

        const hdDomId = utilUniqueDomId('mapilio-hd');

        const label = attribution
            .append('label')
            .attr('for', hdDomId)
            .attr('class', 'mapilio-hd');

        label
            .append('input')
            .attr('type', 'checkbox')
            .attr('id', hdDomId)
            .property('checked', _isHD)
            .on('click', d3_event => {
                d3_event.stopPropagation();
                _isHD = !_isHD;
                _quality = _isHD ? 'high' : 'low';
                _photoFrame?.setQuality(_quality);
            });

        label
            .append('span')
            .call(t.append('mapilio.hd'));

        const capturedBy = attribution
            .append('span')
            .attr('class', 'captured_by');
        const separator = attribution
            .append('span');

        getUsername(d.created_by_id)
            .then(username => {
                capturedBy.text('@' + username);
                separator.text('|');
            })
            .catch(() => {});

        if (d.capture_time) {
            attribution
                .append('span')
                .attr('class', 'captured_at')
                .text(localeDateString(d.capture_time));
            attribution
                .append('span')
                .text('|');
        }

        attribution
            .append('a')
            .attr('class', 'image-link')
            .attr('target', '_blank')
            .attr('href', `https://mapilio.com/app?lat=${d.loc[1]}&lng=${d.loc[0]}&zoom=17&pId=${d.id}`)
            .text('mapilio.com');

        _photoFrame
            ?.showPhotoFrame(wrap)
            .setQuality(_quality)
            .selectPhoto(d, keepOrientation);

        return this;
    }

    ensureViewerLoaded(context: coreContext) {
        if (_loadViewerPromise) return _loadViewerPromise;

        const that = this;

        let wrap = context.container().select('.photoviewer').selectAll<HTMLDivElement, 0>('.mapilio-wrapper')
            .data<0>([0]);

        let wrapEnter = wrap.enter()
            .append('div')
            .attr('class', 'photo-wrapper mapilio-wrapper')
            .classed('hide', true);

        wrapEnter
            .append('div')
            .attr('class', 'photo-attribution fillD');

        const controlsEnter = wrapEnter
            .append('div')
            .attr('class', 'photo-controls-wrap')
            .append('div')
            .attr('class', 'photo-controls-mapilio');

        controlsEnter
            .append('button')
            .classed('back', true)
            .on('click.back', step(-1))
            .text('◄');

        controlsEnter
            .append('button')
            .classed('forward', true)
            .on('click.forward', step(1))
            .text('►');

        dispatch.on('loadedImages.controls', () => updateControls(context));

        _loadViewerPromise = mapilioPhotoFrame(context, wrapEnter.merge(wrap))
            .then(function(frame) {
                _photoFrame = frame;
                _photoFrame.event.on('viewerChanged', () => dispatch.call('viewerChanged'));
                _photoFrame.event.on('loaded', isHD => {
                    if (_quality !== 'auto') return;
                    _isHD = isHD;
                    context.container().select('.photoviewer .mapilio-hd input').property('checked', isHD);
                });
            })
            .catch(function() {
                _loadViewerPromise = null;
            });

        function step(stepBy: -1 | 1) {
            return function () {
                const nextImage = getNeighbor(stepBy);
                if (!nextImage) return;

                context.map().centerEase(nextImage.loc);

                that.selectImage(context, nextImage.id, true);
            };
        }

        return _loadViewerPromise;
    }

    showViewer(context: coreContext) {
        const wrap = context.container().select('.photoviewer');
        const isHidden = wrap.selectAll('.photo-wrapper.mapilio-wrapper.hide').size();

        if (isHidden) {
            for (const service of Object.values(services)) {
                if (service === this) continue;
                if (service && 'hideViewer' in service && typeof service.hideViewer === 'function') {
                    service.hideViewer(context);
                }
            }
            // hideViewer() of the other services clears the photo from the hash
            if (_activeImage) patchHash({ photo: 'mapilio/' + _activeImage.id });
            this.setStyles(context, null);

            wrap.classed('hide', false)
                .selectAll('.photo-wrapper.mapilio-wrapper')
                .classed('hide', false);
        }

        return this;
    }

    /**
     * hideViewer()
     */
    hideViewer(context: coreContext) {
        let viewer = context.container().select('.photoviewer');
        if (!viewer.empty()) viewer.datum(null);

        patchHash({ photo: null });

        viewer
            .classed('hide', true)
            .selectAll('.photo-wrapper')
            .classed('hide', true);

        context.container().selectAll('.viewfield-group, .sequence, .icon-sign')
            .classed('currentView', false);

        this.setActiveImage();
        return this.setStyles(context, null);
    }

    // Return the current cache
    cache() {
        return _cache;
    }
};
