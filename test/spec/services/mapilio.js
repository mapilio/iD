import { select as d3_select } from 'd3-selection';
import { fn } from '@vitest/spy';
import fetchMock from 'fetch-mock';

describe('iD.serviceMapilio', function() {
    const pano = {
        id: 1,
        loc: [10, 0],
        sequence_id: 'a',
        created_by_id: 7,
        uploaded_hash: 'c0ffee',
        filename: 'one.JPG',
        isPano: true
    };
    const flat = { ...pano, id: 2, filename: 'two.JPG', isPano: false };
    let context, container, mapilio, scenes, listeners, loadScene, yaw;

    const isHidden = frame => container.select(`.mapilio-wrapper .${frame}`).classed('hide');
    const shownPanorama = () => scenes[loadScene.mock.lastCall[0]].panorama;

    beforeAll(async function() {
        scenes = {};
        listeners = {};
        const viewer = {
            on: (type, listener) => {
                listeners[type] = listener;
                return viewer;
            },
            addScene: (id, options) => { scenes[id] = options; },
            loadScene: (...args) => loadScene(...args),
            removeScene: () => {},
            isLoaded: () => true,
            resize: () => {},
            getYaw: () => yaw,
            getPitch: () => 0,
            getHfov: () => 100
        };
        window.pannellum = { viewer: () => viewer };

        context = iD.coreContext().assetPath('../dist/').init();
        context.ui = () => ({ photoviewer: { on: () => {}, viewerSize: () => [320, 240] } });
        container = d3_select(document.createElement('div'));
        container.append('div').attr('class', 'photoviewer');
        context.container(container);

        mapilio = iD.serviceMapilio;
        mapilio.init();
        await mapilio.ensureViewerLoaded(context);
    });

    afterAll(function() {
        delete window.pannellum;
    });

    beforeEach(function() {
        yaw = 0;
        loadScene = fn();
        fetchMock.reset();
        fetchMock.mock(/search-user/, { data: [{ username: 'mapper' }] });
        mapilio.reset();
        Object.assign(mapilio.cache().images.forImageId, { 1: pano, 2: flat });
    });

    afterEach(function() {
        mapilio.hideViewer(context);
        fetchMock.reset();
    });

    it('shows panoramas in the pannellum frame', function() {
        mapilio.selectImage(context, 1);
        expect(isHidden('pannellum-frame')).toBe(false);
        expect(isHidden('plane-frame')).toBe(true);
        expect(shownPanorama()).toBe('https://cdn.mapilio.com/im/c0ffee/one.JPG/1080');
    });

    it('shows other photos in the plane frame', function() {
        mapilio.selectImage(context, 2);
        expect(isHidden('pannellum-frame')).toBe(true);
        expect(isHidden('plane-frame')).toBe(false);
        expect(container.select('.plane-photo').attr('src')).toBe('https://cdn.mapilio.com/im/c0ffee/two.JPG/1080');
    });

    it('keeps the orientation when switching to high resolution', async () => {
        mapilio.selectImage(context, 1);
        await vi.waitFor(() => expect(container.select('.photo-attribution input').empty()).toBe(false));

        yaw = 30;
        container.select('.photo-attribution input').node().click();
        expect(shownPanorama()).toMatch(/\/2080$/);
        expect(loadScene.mock.lastCall[2]).toBe(30);
        container.select('.photo-attribution input').node().click();
        expect(shownPanorama()).toMatch(/\/1080$/);
    });

    it('fires viewerChanged when a panorama is turned', function() {
        mapilio.selectImage(context, 1);
        const spy = fn();
        mapilio.event.on('viewerChanged', spy);
        yaw = 30;
        listeners.animatefinished();
        mapilio.event.on('viewerChanged', null);

        expect(spy).toHaveBeenCalledOnce();
        expect(mapilio.photoFrame().getYaw()).toBe(30);
    });
});
