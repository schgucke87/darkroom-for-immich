"""LaMa from opencv_zoo stores its weights block-quantized (int8, DequantizeLinear
with block_size, opset 21).  onnxruntime's CUDA provider cannot run blocked
DequantizeLinear, so the model fails on the graphics card.  The weights are
constants: compute them once here and store float32 initializers - the
network is unchanged (the CPU does exactly this computation at run time).

Usage: python dequantize.py in.onnx out.onnx
"""
import sys

import numpy as np
import onnx
from onnx import helper, numpy_helper


def blocked(a: np.ndarray, axis: int, block: int, n: int) -> np.ndarray:
    """scale / zero point of a blocked quantization -> full size along axis"""
    return np.repeat(a, block, axis=axis).take(np.arange(n), axis=axis)


def main(src: str, dst: str):
    m = onnx.load(src)
    g = m.graph
    const = {i.name: numpy_helper.to_array(i) for i in g.initializer}
    for n in g.node:  # Constant nodes count as constants too
        if n.op_type == "Constant":
            for a in n.attribute:
                if a.name == "value":
                    const[n.output[0]] = numpy_helper.to_array(a.t)
    keep, new_init, done = [], {}, 0
    for n in g.node:
        if n.op_type == "DequantizeLinear" and all(i in const or i == "" for i in n.input):
            att = {a.name: helper.get_attribute_value(a) for a in n.attribute}
            x = const[n.input[0]].astype(np.float32)
            scale = const[n.input[1]].astype(np.float32)
            zp = const[n.input[2]].astype(np.float32) if len(n.input) > 2 and n.input[2] else None
            axis = att.get("axis", 1) % max(1, x.ndim)
            block = att.get("block_size", 0)
            if scale.ndim == 0 or scale.size == 1:
                s, z = scale.reshape(()), (zp.reshape(()) if zp is not None else 0.0)
            elif block:
                s = blocked(scale, axis, block, x.shape[axis])
                z = blocked(zp, axis, block, x.shape[axis]) if zp is not None else 0.0
            else:  # per axis
                shp = [1] * x.ndim
                shp[axis] = -1
                s, z = scale.reshape(shp), (zp.reshape(shp) if zp is not None else 0.0)
            y = ((x - z) * s).astype(np.float32)
            new_init[n.output[0]] = numpy_helper.from_array(y, n.output[0])
            done += 1
        else:
            keep.append(n)
    used = {i for n in keep for i in n.input} | {o.name for o in g.output}
    inits = [i for i in g.initializer if i.name in used] + [t for k, t in new_init.items() if k in used]
    del g.node[:]
    g.node.extend(keep)
    del g.initializer[:]
    g.initializer.extend(inits)
    # drop Constant nodes nobody reads any more
    used = {i for n in g.node for i in n.input} | {o.name for o in g.output}
    nodes = [n for n in g.node if not (n.op_type == "Constant" and n.output[0] not in used)]
    del g.node[:]
    g.node.extend(nodes)
    left = sum(1 for n in g.node if n.op_type == "DequantizeLinear")
    onnx.checker.check_model(m)
    onnx.save(m, dst)
    print(f"dequantized {done} weights, {left} DequantizeLinear left -> {dst}")
    if left:
        sys.exit(1)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
