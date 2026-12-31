import { select as d3_select } from 'd3-selection';
import { dispatch as d3_dispatch } from 'd3-dispatch';
import { setTimeout } from 'node:timers/promises';

describe('iD.svgMapilioImages', function() {
    const projection = iD.geoRawMercator()
        .scale(iD.geoZoomToScale(20))
        .translate([0, 0])
        .clipExtent([[-1000, -1000], [1000, 1000]]);
    let container, surface, layer, mapilio, yaw, isTransformed;

    function cacheImages(...images) {
        const cache = mapilio.cache().images;
        for (const image of images) {
            const data = {
                loc: [0, 0],
                capture_time: '2020-01-01 10:00:00.0',
                capture_time_parsed: new Date('2020-01-01T10:00:00'),
                sequence_id: 'a',
                heading: 90,
                isPano: true,
                ...image
            };
            cache.forImageId[data.id] = data;
            cache.rtree.insert({ minX: data.loc[0], minY: data.loc[1], maxX: data.loc[0], maxY: data.loc[1], data });
        }
    }

    const marker = id => surface.selectAll('.viewfield-group').filter(d => d.id === id);
    const rotation = id => +marker(id).attr('transform').match(/rotate\((-?\d+)/)[1];

    async function draw() {
        surface.call(layer);
        await setTimeout(0);
    }

    beforeEach(async function() {
        const context = iD.coreContext().assetPath('../dist/').init();
        container = d3_select(document.createElement('div'));
        context.container(container);
        isTransformed = false;
        context.map = () => ({ zoom: () => 20, isTransformed: () => isTransformed });
        surface = container.append('svg');

        yaw = 0;
        mapilio = Object.assign(Object.create(iD.serviceMapilio), {
            event: d3_dispatch('viewerChanged', 'loadedImages', 'loadedLines'),
            photoFrame: () => ({ getYaw: () => yaw }),
            loadImages: () => {},
            loadLines: () => {}
        });
        iD.serviceMapilio.init();
        mapilio.reset();
        iD.services.mapilio = mapilio;

        layer = iD.svgMapilioImages(projection, context, d3_dispatch('change', 'photoDatesChanged'));
        iD.svgMapilioImages.enabled = true;

        cacheImages({ id: 1, heading: 90 }, { id: 2, heading: 45, loc: [0.0001, 0] });
        mapilio.setActiveImage(mapilio.cachedImage(1));
        await draw();
    });

    afterEach(function() {
        iD.svgMapilioImages.enabled = false;
        mapilio.setActiveImage();
        mapilio.reset();
        delete iD.services.mapilio;
    });

    it('shows the heading of the photos', function() {
        expect(rotation(1)).toBe(90);
        expect(rotation(2)).toBe(45);
    });

    it('rotates the viewfield of the selected photo with the view', async () => {
        yaw = 30;
        mapilio.event.call('viewerChanged');
        expect(marker(1).classed('currentView')).toBe(true);
        expect(rotation(1)).toBe(120);
        expect(rotation(2)).toBe(45);

        await draw();
        expect(rotation(1)).toBe(120);
        expect(rotation(2)).toBe(45);
    });

    it('rotates the viewfield with the next redraw if the map is transformed', async () => {
        isTransformed = true;
        yaw = -30;
        mapilio.event.call('viewerChanged');
        expect(rotation(1)).toBe(90);

        await draw();
        expect(rotation(1)).toBe(60);
    });

    it('shows panoramas as circles, except for the selected one', function() {
        const shape = id => marker(id).select('.viewfield').attr('d');
        expect(shape(1)).toMatch(/^M 6,9 /);
        expect(shape(2)).toMatch(/^M 8,13 /);
    });
});
