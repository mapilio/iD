import { select as d3_select } from 'd3-selection';
import { fn } from '@vitest/spy';
import fetchMock from 'fetch-mock';
import { PbfWriter } from 'pbf';
import { setTimeout } from 'node:timers/promises';

describe('iD.serviceMapilio', function() {
    const dimensions = [64, 64];
    let context, mapilio;

    function vectorTile(points) {
        const keys = [...new Set(points.flatMap(Object.keys))];
        const values = [...new Set(points.flatMap(Object.values))];
        const message = (pbf, tag, write) => pbf.writeMessage(tag, (_, child) => write(child), null);

        const tile = new PbfWriter();
        message(tile, 3, layer => {
            layer.writeStringField(1, 'map_points');
            points.forEach((point, i) => message(layer, 2, feature => {
                feature.writePackedVarint(2, Object.entries(point)
                    .flatMap(([key, value]) => [keys.indexOf(key), values.indexOf(value)]));
                feature.writeVarintField(3, 1);
                feature.writePackedVarint(4, [9, 200 * (i + 1), 200]);
            }));
            keys.forEach(key => layer.writeStringField(3, key));
            values.forEach(value => message(layer, 4, pbf => {
                if (typeof value === 'string') pbf.writeStringField(1, value);
                else pbf.writeDoubleField(3, value);
            }));
            layer.writeVarintField(5, 4096);
            layer.writeVarintField(15, 2);
        });
        return new Response(tile.finish());
    }

    function cacheImages(...images) {
        for (const image of images) {
            mapilio.cache().images.forImageId[image.id] = {
                service: 'photo',
                loc: [10, 0],
                capture_time: '2020-01-01 10:00:00.0',
                capture_time_parsed: new Date('2020-01-01T10:00:00'),
                created_by_id: 7,
                sequence_id: 'a',
                hash: `hash-${image.id}`,
                filename: `${image.id}.jpg`,
                heading: 90,
                width: 5760,
                height: 2880,
                isPano: true,
                ...image
            };
        }
    }

    beforeEach(() => {
        iD.services.mapilio = iD.serviceMapilio;
    });

    afterEach(() => {
        delete iD.services.mapilio;
    });

    beforeEach(function() {
        context = iD.coreContext().assetPath('../dist/').init();
        context.projection
            .scale(iD.geoZoomToScale(14))
            .translate([-116508, 0])  // 10,0
            .clipExtent([[0,0], dimensions]);

        mapilio = iD.services.mapilio;
        mapilio.init();
        mapilio.reset();
        fetchMock.reset();
    });

    afterEach(function() {
        mapilio.event.on('loadedImages', null);
        fetchMock.reset();
    });


    describe('#init', function() {
        it('Initializes cache one time', function() {
            const cache = mapilio.cache();
            expect(cache).to.have.property('images');
            expect(cache).to.have.property('sequences');

            mapilio.init();
            const cache2 = mapilio.cache();
            expect(cache).toEqual(cache2);
        });
    });

    describe('#reset', function() {
        it('resets cache', function() {
            mapilio.cache().foo = 'bar';
            mapilio.reset();
            expect(mapilio.cache()).not.toHaveProperty('foo');
        });
    });

    describe('#loadImages', function() {
        const point = {
            id: 1,
            sequence_uuid: 'a',
            capture_time: '2020-01-01 10:00:00.0',
            created_by_id: 7,
            uploaded_hash: 'c0ffee',
            filename: 'one.JPG',
            heading: 90
        };

        async function load(points) {
            fetchMock.mock(/geo\.mapilio\.com/, vectorTile(points));
            const loaded = new Promise(resolve => {
                mapilio.event.on('loadedImages', resolve);
            });
            mapilio.loadImages(context.projection);
            await loaded;
        }

        it('fires loadedImages when images are loaded', async () => {
            await load([{ ...point, resolution: '5760x2880' }]);

            const image = mapilio.cachedImage(1);
            expect(image.sequence_id).toBe('a');
            expect(image.hash).toBe('c0ffee');
            expect(image.filename).toBe('one.JPG');
            expect(image.width).toBe(5760);
            expect(image.height).toBe(2880);
            expect(image.heading).toBe(90);
        });

        it('tells panoramas from flat photos', async () => {
            await load([
                { ...point, id: 1, resolution: '5760x2880' },
                { ...point, id: 2, resolution: '4000x2256' },
                { ...point, id: 3, resolution: '3000x3000' },
            ]);
            expect(mapilio.cachedImage(1).isPano).toBe(true);
            expect(mapilio.cachedImage(2).isPano).toBe(false);
            expect(mapilio.cachedImage(3).isPano).toBe(false);
        });

        it('loads images without a usable resolution', async () => {
            await load([
                { ...point, id: 1 },
                { ...point, id: 2, resolution: 'nonexnone' },
                { ...point, id: 3, resolution: '0x0' },
            ]);
            expect(mapilio.cachedImage(1).isPano).toBeUndefined();
            expect(mapilio.cachedImage(2).isPano).toBeUndefined();
            expect(mapilio.cachedImage(3).isPano).toBeUndefined();
        });

        it('does not load images around null island', async () => {
            const spy = fn();
            fetchMock.mock(/geo\.mapilio\.com/, vectorTile([point]));
            context.projection.translate([0, 0]);

            mapilio.event.on('loadedImages', spy);
            mapilio.loadImages(context.projection);

            await setTimeout(200);
            expect(spy).not.toHaveBeenCalled();
            expect(fetchMock.calls().length).toEqual(0);
        });
    });

    describe('#images', function() {
        it('returns images in the visible map area', function() {
            const features = [
                { minX: 10, minY: 0, maxX: 10, maxY: 0, data: { id: 0, loc: [10,0], sequence_id: 'a' } },
                { minX: 10, minY: 0, maxX: 10, maxY: 0, data: { id: 1, loc: [10,0], sequence_id: 'a' } },
                { minX: 10, minY: 1, maxX: 10, maxY: 1, data: { id: 2, loc: [10,1], sequence_id: 'a' } }
            ];

            mapilio.cache().images.rtree.load(features);
            expect(mapilio.images(context.projection).map(d => d.id)).toEqual([0, 1]);
        });
    });

    describe('#sequences', function() {
        it('returns sequence linestrings in the visible map area', function() {
            mapilio.cache().images.rtree.load([
                { minX: 10, minY: 0, maxX: 10, maxY: 0, data: { id: 0, loc: [10,0], sequence_id: 'a' } },
                { minX: 10, minY: 1, maxX: 10, maxY: 1, data: { id: 1, loc: [10,1], sequence_id: 'b' } }
            ]);
            const line = { type: 'Feature', properties: { id: 5, sequence_uuid: 'a' } };
            mapilio.cache().sequences.lineString.a = [line];
            mapilio.cache().sequences.lineString.b = [{ ...line, properties: { id: 6, sequence_uuid: 'b' } }];

            expect(mapilio.sequences(context.projection)).toEqual([line]);
        });
    });


    describe('photo viewer', function() {
        let container, image, show, view;
        const viewers = [];

        const button = name => container.select(`.mapilio-wrapper button.${name}`);
        const shownIds = () => show.mock.calls.map(([image]) => image.id);
        const photoHash = () => iD.utilStringQs(window.location.hash).photo;

        beforeAll(function() {
            container = d3_select('body').append('div');
            container.append('div').attr('class', 'photoviewer hide');
        });

        afterAll(function() {
            container.remove();
            delete window.mapilio;
        });

        beforeEach(function() {
            context.container(container);
            context.map = () => ({ centerEase: fn() });
            fetchMock.mock(/end\.mapilio\.com\/api\/search-user/, { data: [{ username: 'mapper' }] });
            view = { yaw: 0, pitch: 0, hfov: 100, flat: false };
            show = fn(next => { image = next; return Promise.resolve(); });

            window.mapilio = {
                CoreViewer: class {
                    constructor(options) {
                        this.options = options;
                        viewers.push(this);
                    }
                    on(type, listener) { this[type] = listener; }
                    show(...args) { return show(...args); }
                    getImage() { return image; }
                    getView() { return view; }
                    resize() {}
                    setOptions(options) { Object.assign(this.options, options); }
                },
                mapilioSource: options => ({ key: options.hash }),
                mapilioFileUrl: options => `https://example.com/${options.hash}/${options.filename}`
            };
        });

        afterEach(function() {
            mapilio.hideViewer(context);
        });

        it('opens without a photo if the viewer can not be loaded', async () => {
            delete window.mapilio;
            cacheImages({ id: 1 });

            for (let i = 0; i < 2; i++) {
                const loaded = mapilio.ensureViewerLoaded(context);
                const script = document.querySelector('#ideditor-mapilio-viewerjs');
                expect(script.getAttribute('src')).toBe('../dist/mapilio/mapilio-viewer-core.min.js');
                script.dispatchEvent(new Event('error'));
                await loaded;
                expect(document.querySelector('#ideditor-mapilio-viewerjs')).toBeNull();
            }

            mapilio.selectImage(context, 1).showViewer(context);
            expect(mapilio.photoFrame()).toBeUndefined();
            expect(container.select('.photoviewer').classed('hide')).toBe(false);
            expect(container.selectAll('.mapilio-wrapper').size()).toBe(1);
            expect(container.select('.image-link').attr('href')).toContain('pId=1');
        });

        it('shows a photo with its attribution', async () => {
            cacheImages({ id: 1 });
            await mapilio.ensureViewerLoaded(context);
            mapilio.selectImage(context, 1).showViewer(context);
            await setTimeout(0);

            expect(shownIds()).toEqual([1]);
            expect(photoHash()).toBe('mapilio/1');
            expect(container.select('.mapilio-wrapper').classed('hide')).toBe(false);
            expect(container.select('.captured_by').text()).toBe('@mapper');
            expect(container.select('.captured_at').text()).toContain('2020');
            expect(container.select('.image-link').attr('href')).toContain('pId=1');
        });

        it('lets the viewer decide on the high resolution until the user does', async () => {
            const box = () => container.select('.mapilio-hd input').node();
            cacheImages({ id: 1 }, { id: 2 });
            await mapilio.ensureViewerLoaded(context);
            mapilio.selectImage(context, 1).showViewer(context);
            const [viewer] = viewers;
            expect(container.select('.mapilio-hd').text()).toBe('High resolution');
            expect(viewer.options.quality).toBe('auto');
            expect(box().checked).toBe(true);

            viewer.load({ stage: 'sharp', limited: true });
            expect(box().checked).toBe(false);
            button('forward').dispatch('click');
            expect(box().checked).toBe(false);

            box().click();
            viewer.load({ stage: 'sharp', limited: true });
            expect(viewer.options.quality).toBe('high');
            expect(box().checked).toBe(true);

            box().click();
            viewer.load({ stage: 'sharp', limited: false });
            expect(viewer.options.quality).toBe('low');
            mapilio.hideViewer(context);
            mapilio.selectImage(context, 1).showViewer(context);
            expect(viewer.options.quality).toBe('low');
            expect(box().checked).toBe(false);
        });

        it('reuses the viewer and requests no details of the sequence', async () => {
            cacheImages({ id: 1 }, { id: 2 }, { id: 3 });
            await mapilio.ensureViewerLoaded(context);
            mapilio.selectImage(context, 1).showViewer(context);
            button('forward').dispatch('click');
            button('forward').dispatch('click');
            await setTimeout(0);

            expect(shownIds()).toEqual([1, 2, 3]);
            expect(viewers.length).toBe(1);
            expect(fetchMock.calls().length).toBe(1);
        });

        it('steps through the photos of the sequence in the order of capture', async () => {
            const at = time => ({ capture_time_parsed: new Date(`2020-01-01T${time}`) });
            cacheImages(
                { id: 4, ...at('10:00:00') },
                { id: 5, ...at('10:00:01'), sequence_id: 'b' },
                { id: 6, ...at('10:00:05') },
                { id: 9, ...at('10:00:03') },
                { id: 8, ...at('10:00:03') },
            );
            await mapilio.ensureViewerLoaded(context);

            mapilio.selectImage(context, 4);
            expect(button('back').property('disabled')).toBe(true);
            expect(button('forward').property('disabled')).toBe(false);

            button('back').dispatch('click');
            expect(shownIds()).toEqual([4]);

            for (let i = 0; i < 5; i++) button('forward').dispatch('click');
            expect(shownIds()).toEqual([4, 8, 9, 6]);
            expect(button('back').property('disabled')).toBe(false);
            expect(button('forward').property('disabled')).toBe(true);

            button('back').dispatch('click');
            expect(mapilio.getActiveImage().id).toBe(9);

            mapilio.selectImage(context, null);
            expect(button('back').property('disabled')).toBe(true);
            expect(button('forward').property('disabled')).toBe(true);
        });

        it('keeps the orientation when stepping, but not when opening another photo', async () => {
            cacheImages({ id: 1 }, { id: 2 });
            await mapilio.ensureViewerLoaded(context);
            mapilio.selectImage(context, 1);
            button('forward').dispatch('click');
            mapilio.selectImage(context, 1);

            expect(show.mock.calls.map(([, options]) => !!options.keepView)).toEqual([false, true, false]);
        });

        it('allows to step on once more photos of the sequence are loaded', async () => {
            cacheImages({ id: 1 });
            await mapilio.ensureViewerLoaded(context);
            mapilio.selectImage(context, 1);
            expect(button('forward').property('disabled')).toBe(true);

            fetchMock.mock(/geo\.mapilio\.com/, vectorTile([
                { id: 2, sequence_uuid: 'a', capture_time: '2020-01-01 10:00:01.0', resolution: '5760x2880' }
            ]));
            mapilio.loadImages(context.projection);
            await vi.waitFor(() => expect(mapilio.cachedImage(2)).toBeDefined());
            expect(button('forward').property('disabled')).toBe(false);
        });

        it('fires viewerChanged when the view changes', async () => {
            cacheImages({ id: 1 });
            await mapilio.ensureViewerLoaded(context);
            mapilio.selectImage(context, 1);
            await setTimeout(0);

            const spy = fn();
            mapilio.event.on('viewerChanged', spy);
            view.yaw = 30;
            viewers[0].view();
            mapilio.event.on('viewerChanged', null);

            expect(spy).toHaveBeenCalledOnce();
            expect(mapilio.photoFrame().getYaw()).toBe(30);
        });

        it('replaces the viewers of the other services, but keeps its photo in the hash', async () => {
            const hideViewer = fn(() => { window.location.hash = '#background=none'; });
            iD.services.other = { hideViewer };
            cacheImages({ id: 1 });
            await mapilio.ensureViewerLoaded(context);
            mapilio.selectImage(context, 1).showViewer(context).showViewer(context);
            delete iD.services.other;

            expect(hideViewer).toHaveBeenCalledExactlyOnceWith(context);
            expect(photoHash()).toBe('mapilio/1');
        });

        it('hides the viewer', async () => {
            cacheImages({ id: 1 });
            await mapilio.ensureViewerLoaded(context);
            mapilio.selectImage(context, 1).showViewer(context);
            mapilio.hideViewer(context);

            expect(container.select('.photoviewer').classed('hide')).toBe(true);
            expect(mapilio.getActiveImage()).toBeNull();
            expect(photoHash()).toBeUndefined();
        });
    });
});
