# RakeGauge

RakeGauge is a phone-friendly inspection instrument for fine surface defects: scratches, pits, and dents. It uses photometric stereo. The camera stays still. A separate lamp moves. Several photos of the same view, each lit from a different direction, are solved for surface normals, albedo, relative height, and curvature.

It is aimed at electronics refurbishers and small workshops that need a record of damage without an industrial light dome.

## Setup

```bash
npm install
npm test
npm run dev
```

The dev server listens on `http://127.0.0.1:5173`.

```bash
npm run build
npm run preview
```

Regenerate the built-in sample sets with `npm run samples`.

No API keys are required. Processing runs in the browser.

## Capture

Classic photometric stereo is not valid if the phone and its own torch move together, because the camera viewpoint changes. Use this method:

1. Prop the phone so it cannot move. Dim the room.
2. Keep the part still.
3. Hold a second lamp, or a second phone used only as a torch, at about 50 degrees from the surface.
4. Take one photo at each clock position: 12:00, 1:30, 3:00, and so on. Eight frames are the guided default. Four is the minimum.
5. Do not touch the camera between shots. The first frame is shown as a faint overlay so you can see drift.

You can also upload a set and assign the lamp clock position for each frame.

Before a frame is kept, the capture screen scores brightness, sharpness, clipping, and drift from the first frame. A weak frame is refused unless you allow it. The Android camera screen shows the same checks on the live preview and draws the first frame as a faint overlay.

A matte white ball, or a shiny ball, can be marked in the frame. The ball is used only to estimate light direction. It is then filled so its height does not dominate the part.

## What the instrument computes

- Alignment of small rotations and translations between frames
- sRGB linearization, then robust photometric stereo with shadow, glare, and moderate-highlight rejection
- Frame brightness equalization when one lamp shot is clearly brighter, using the 98th percentile so a moving highlight is less likely to be treated as lamp power. Sets with provided light directions, or a marked sphere, are not equalized.
- Normal, albedo, height, curvature, local residual, hold-out residual, and confidence maps
- A two-click residual profile, defect-area percentage, light-direction plot, per-frame alignment table, and PNG export of the current map
- Defect segmentation and measurement of length, half-depth width, and relative depth
- A noise floor estimated from the residual, so speckles are less likely to become defects
- Pass or fail against editable tolerances
- Optional scale calibration from a known length
- Optional near-lamp reconstruction when camera and lamp distances are entered
- An interactive relightable view
- Saved inspection history on the device
- Batch inspection of several sets
- HTML and PDF inspection reports
- Comparison against a reference part
- Before and after defect tracking

Without a scale, lengths are in pixels and depth is relative. Photometric stereo integrates slopes, so it does not recover absolute depth on its own. A known length converts pixels to millimetres. Depth in millimetres then assumes the reconstructed slopes are in those same pixel units. It is still an estimate, not a certified gauge reading.

## Sample sets

All built-in sets are physically rendered synthetic captures. They are labeled as renders, not photographs. Each set has eight frames, known light directions, and defects that the pipeline itself must find.

| Set | Purpose |
| --- | --- |
| `anodized-plate` | Scratch, pit, dent, and a printed albedo mark |
| `golden-housing` | Reference part with a shared tooling mark |
| `candidate-housing` | Same part with new damage |
| `before-repair` | Earlier inspection |
| `after-wear` | Lengthened scratch and a new dent |
| `sphere-plate` | Matte reference sphere for light estimation |
| `glossy-plate` | Specular render used to trigger a gloss warning |

## Tests

`npm test` checks that:

- Recovered normals on a smooth synthetic plate stay within 4 degrees mean angular error of the ground truth
- The known scratch, pit, and dent on the defect plate are detected
- A translated frame is aligned back to the reference
- A frame rotated by 4 degrees and shifted is aligned back within about 1 degree and 1.4 px
- Added sensor noise still leaves the labeled defects detectable without a flood of extra marks
- Matte-sphere light directions are recovered within 12 degrees
- Reference comparison and before/after tracking report new or worsened damage
- Provided light directions keep normals within 6 degrees when one lamp frame is brighter, and those frames are not equalized
- A dark frame and a drifted frame are refused by the capture score
- A braced synthetic set is not warped when the estimated correction is tiny
- The built-in anodized-plate sample is processed by the same pipeline and the labeled defects are found

## Real-data check

The earlier 32.7 degree mean normal error on the Queau statuette was an evaluation failure, not a measured surface error. The laser scan is stored in the scanner frame, not the camera frame. The old comparison guessed a 680 mm working distance, reconstructed at 280 px, estimated unsigned PCA normals on the scan, and used a similarity alignment. Matches closer than 3 scan units had a worse mean error, 35.7 degrees, than the full set. A later registration of the scan to the published near-light reconstruction still left a median depth error of 11.8 mm and a best signed normal disagreement of 45 degrees. The scan is therefore not used here as a normal reference.

The same eight photographs were compared with the published near-light solver from [yqueau/near_ps](https://github.com/yqueau/near_ps), run locally in Octave. That repository is GPL-3.0. The images were not committed here. Frames were decoded from the 16-bit RAW files, ambient-subtracted, and reconstructed at 650 by 433 px. Near-lamp mode used the published lamp positions and a 500 mm working distance. Mean angular difference from the reference normals, after flipping the reference Z axis into the camera-facing convention:

- Current near-lamp reconstruction: 25.1 degrees mean, 21.3 median. Hold-out residual 0.069.
- Directional lights aimed at the mask center: 36.0 degrees mean, 32.1 median. Hold-out residual 0.091.

The older 32.7 degree figure and this 25.1 degree figure are not a before-and-after pair. The first compared the reconstruction with an unregistered scan. The second compares it with the published near-light solver.

A plain least-squares solve on the same frames was 23.4 degrees from the reference. Dividing by the published lamp intensities, or by inverse-square falloff, did not improve that simpler solve. Those radiometric corrections are not applied. The remaining gap to the reference solver is mostly the missing joint depth-and-normal solve. Hold-out residual is a fit to the photos, not a depth error.

DiLiGenT was used as a second calibrated set. The dataset notice says all rights reserved, so the images were used locally and not committed. Eight lights were taken at indices 0, 12, ... 84, after dividing by the published intensities. A plain least-squares baseline on those lights has dataset mean 16.67 degrees. RakeGauge before this revision: 21.71 degrees. After this revision: 15.97 degrees.

| Object | Before | After | Least squares |
| --- | ---: | ---: | ---: |
| ball | 44.72 | 3.03 | 3.79 |
| bear | 6.70 | 10.37 | 8.99 |
| buddha | 13.20 | 13.12 | 15.94 |
| cat | 9.52 | 9.56 | 9.56 |
| cow | 25.29 | 25.05 | 27.24 |
| goblet | 28.18 | 19.90 | 21.27 |
| harvest | 33.38 | 30.54 | 32.08 |
| pot1 | 12.19 | 12.19 | 9.50 |
| pot2 | 14.58 | 16.42 | 16.58 |
| reading | 29.31 | 19.46 | 21.70 |

The ball failure was frame equalization. The exported ball occupies about 5 percent of the frame, and the full-frame bright percentile still varied by about 2.7 times after intensity normalization. Equalizing those frames treated shading as lamp power. Skipping equalization for provided light directions fixed the ball and improved the dataset mean. Bear moved from 6.70 to 10.37 degrees, and pot2 from 14.58 to 16.42 degrees. Those two regressions are real. Equalizing every calibrated set again recovered the bear, but the dataset mean rose to 16.48 degrees and the ball stayed fixed only because its 98th-percentile ratio fell below the equalization threshold. The shipped rule keeps the lower dataset mean.

Real defect photographs were scored on the CSEM washer set from [CSEM-MISD](https://doi.org/10.5281/zenodo.5513768). The license is CC BY-NC-ND 4.0, so the images were used locally and not committed. Each test sample was reconstructed from eight lights at the middle elevation. Detected shape-defect boxes were compared with the hand-labeled masks. Mean recall was 10.2 percent of labeled defect pixels. Mean precision of the covered box pixels was high on the samples that produced a box, but six of 18 samples produced no overlapping detection. Hold-out residuals ranged from 0.27 to 0.50, and every sample was flagged as glossy. PSAD and the gear and screw sets were not scored: PSAD is about 100 GB, and the other CSEM archives are several gigabytes of similarly specular metal.

No learned photometric-stereo model is included. CNN-PS is MIT-licensed, but it is a TensorFlow 1 network and is not practical inside the offline Android view. The classical solver already reaches about 3 degrees on the DiLiGenT ball.

Automatic light estimation was measured and is not offered as an app control. After the best rotation, estimated directions missed the calibrated directions by about 20 degrees mean on the statuette. On a synthetic plate the mean miss was about 83 degrees, and normal error rose from under 0.1 degree with known lights to about 8.6 degrees.

## Android

The Android app bundles the same web instrument and adds a Camera2 capture screen. It locks exposure, focus, and white balance when the camera accepts those controls, and it uses the accelerometer to refuse a capture while the phone is moving. Inspections are stored on the device. PDF reports can be shared through the Android share sheet.

Build a signed release APK with `scripts/build-apk.sh`. The signing key is created outside the repository and is not committed. The script writes `RakeGauge-3.0.0-release.apk`.

## Limits

- Glossy paint, polished metal, glass, and mirrors violate the matte-surface assumption. Capture notes report glare, clipping, blur, and camera shift.
- Alignment corrects rotation and translation. A large move, or a change of viewpoint, still needs a new capture.
- Clock positions are approximate. A marked sphere is better.
- Automatic light directions were not accurate enough on the measured sets to use as a control.
- Near-lamp mode depends on distances the operator enters. Those distances are estimates.
- Deep, narrow grooves can be shadowed in most frames. Measured depth is then a lower bound.
- Printed marks are reported as texture when they change albedo without matching relief. They are not graded as shape defects.
- This is an inspection aid, not a traceable metrology instrument.
- The laser scan of the statuette is not registered tightly enough to quote a scan normal error.
- On 18 CSEM washer test samples, eight mid-elevation lights, detected boxes covered 10.2 percent of labeled defect pixels on average. Twelve samples had at least one overlapping detection. Every sample raised the gloss warning, and hold-out residuals were 0.27 to 0.50. The synthetic plates are not evidence that real glossy metal will be found.

## Ideas taken from other work

The implementation is original. These sources suggested features or checks. No code was copied from them.

- [crack-depth-explorer](https://github.com/elmoussaouioumayma/crack-depth-explorer): linearize phone images, drop shadowed readings, measure defect depth below the local surface, and measure width at half depth.
- [Relief Reader](https://github.com/bosons14/relief-reader): fixed phone, moving torch, optional reference ball, drop shadow and glare, flip relief when raised and sunk are ambiguous. The repository has no license file, so only the published method notes were used.
- [Relight issue 80](https://github.com/cnr-isti-vclab/relight/issues/80): users asked for a sphere-less path because highlight picking fails on textured white areas. RakeGauge keeps clock positions as the fallback and treats sphere-less estimation as the less trusted option.
- [Relight](https://github.com/cnr-isti-vclab/relight): scale calibration and shift alignment when the camera moved a little. Relight itself is LGPL/GPL; only the documented workflow was used.
- [AliceVision lighting calibration](https://github.com/alicevision/AliceVision/blob/e2bf52c8/meshroom/aliceVision/LightingCalibration.py): separate matte-sphere and shiny-sphere light estimation.
- [Stonelight](https://devpost.com/software/stonelight): clock-position capture, a warning when light directions are too similar, and a relightable view.
- [Tomomi Research photometric stereo notes](https://www.tomomi-research.com/en/technology/photometric-stereo) and their public posts on roughness: separate shape from reflectance, and report areal roughness on the residual surface.
- [Omron FH photometric stereo light](https://www.ateg.de/frontend/media/productfilepool/1539861767_Brochure_Vision_Systems_FH_series.pdf): printed characters stay in the texture image, while dents show up as shape.

Industrial rigs from Tomomi Research and Rongcheer, and NACK3D for phone texture capture, are the nearby tools. RakeGauge is aimed at inspection records rather than texture authoring or a fixed factory dome.

## Fonts

IBM Plex Sans and IBM Plex Mono are included under the SIL Open Font License. See `public/fonts/IBM-Plex-LICENSE.txt`.
