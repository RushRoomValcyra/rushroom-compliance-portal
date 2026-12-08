"""STEP -> GLB for the storefront, and the part's size.

Runs in the geometry kernel's venv (OCP, the same Open CASCADE the drawing
worker uses). docs/STOREFRONT_GEOMETRY.md §3.

    python convert.py <in.step> <out.glb>

Prints one line to stdout:  GEOMETRY_SUMMARY {"extents_mm": [x, y, z], ...}
Exit 0 = converted. Exit 2 = refused (the line says why). Anything else = crash.

The GLB is glTF's frame: metres, Y up (Fusion is millimetres, Z up). The
extents are the STEP's own, in millimetres along its X, Y and Z, measured on
the exact solid (not the mesh). The storefront compares them sorted, so a part
modelled lying down still matches a mesh standing up.
"""
import json
import sys

try:  # OCP 7.x names; OCP 8 moved the collection types to OCP.OCP.collections
    from OCP.TColStd import TColStd_IndexedDataMapOfStringString as FileInfo
    from OCP.TDF import TDF_LabelSequence as LabelSequence
except ImportError:
    from OCP.OCP.collections import IndexedDataMap_TCollection_AsciiString_TCollection_AsciiString as FileInfo
    from OCP.OCP.collections import Sequence_TDF_Label as LabelSequence

from OCP.BRepBndLib import BRepBndLib
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.Bnd import Bnd_Box
from OCP.GProp import GProp_GProps
from OCP.BRepGProp import BRepGProp
from OCP.IFSelect import IFSelect_RetDone
from OCP.Message import Message_ProgressRange
from OCP.RWGltf import RWGltf_CafWriter
from OCP.RWMesh import RWMesh_CoordinateSystem
from OCP.STEPCAFControl import STEPCAFControl_Reader
from OCP.TCollection import TCollection_AsciiString, TCollection_ExtendedString
from OCP.TDocStd import TDocStd_Document
from OCP.TopAbs import TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.XCAFDoc import XCAFDoc_DocumentTool

# Mesh fineness for the GLB (mm). The storefront's own meshes are panels with
# bevels; 0.1 mm chord and 0.5 rad keep a 3 mm radius round without bloating a
# flat panel. ASSUMED, tune against file size once real parts have run.
LINEAR_DEFLECTION_MM = 0.1
ANGULAR_DEFLECTION_RAD = 0.5


def summary(**kw):
    print("GEOMETRY_SUMMARY " + json.dumps(kw, sort_keys=True))


def refuse(reason):
    summary(ok=False, reason=reason)
    sys.exit(2)


def read_step(path):
    doc = TDocStd_Document(TCollection_ExtendedString("XmlOcaf"))
    reader = STEPCAFControl_Reader()
    reader.SetColorMode(True)
    reader.SetNameMode(True)
    if reader.ReadFile(path) != IFSelect_RetDone:
        refuse("the STEP file could not be read")
    if not reader.Transfer(doc):
        refuse("the STEP file has no geometry that transfers")
    return doc


def free_shapes(doc):
    tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    labels = LabelSequence()
    tool.GetFreeShapes(labels)
    return [tool.GetShape_s(labels.Value(i)) for i in range(1, labels.Length() + 1)]


def main(argv):
    if len(argv) != 3:
        print("usage: convert.py <in.step> <out.glb>", file=sys.stderr)
        return 64
    step_path, glb_path = argv[1], argv[2]
    doc = read_step(step_path)
    shapes = free_shapes(doc)
    if not shapes:
        refuse("the STEP file holds no shape")

    box = Bnd_Box()
    solids = 0
    volume = 0.0
    for shape in shapes:
        BRepBndLib.AddOptimal_s(shape, box, False, False)
        exp = TopExp_Explorer(shape, TopAbs_SOLID)
        while exp.More():
            solids += 1
            props = GProp_GProps()
            BRepGProp.VolumeProperties_s(exp.Current(), props)
            volume += props.Mass()
            exp.Next()
        BRepMesh_IncrementalMesh(shape, LINEAR_DEFLECTION_MM, False, ANGULAR_DEFLECTION_RAD, True)
    if box.IsVoid():
        refuse("the STEP file has an empty bounding box")
    if solids == 0:
        refuse("the STEP file has no solid (surfaces only)")
    lo, hi = box.CornerMin(), box.CornerMax()
    xmin, ymin, zmin, xmax, ymax, zmax = lo.X(), lo.Y(), lo.Z(), hi.X(), hi.Y(), hi.Z()

    writer = RWGltf_CafWriter(TCollection_AsciiString(glb_path), True)
    conv = writer.ChangeCoordinateSystemConverter()
    conv.SetInputLengthUnit(0.001)                      # STEP in mm
    conv.SetInputCoordinateSystem(RWMesh_CoordinateSystem.RWMesh_CoordinateSystem_Zup)
    conv.SetOutputLengthUnit(1.0)                       # glTF in m
    conv.SetOutputCoordinateSystem(RWMesh_CoordinateSystem.RWMesh_CoordinateSystem_glTF)
    if not writer.Perform(doc, FileInfo(), Message_ProgressRange()):
        refuse("the GLB could not be written")

    summary(ok=True,
            extents_mm=[round(xmax - xmin, 2), round(ymax - ymin, 2), round(zmax - zmin, 2)],
            solids=solids, volume_mm3=round(volume, 1),
            deflection_mm=LINEAR_DEFLECTION_MM)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
