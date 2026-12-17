import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../services/api_client.dart';
import '../../services/productos_service.dart';
import 'product_detail_screen.dart';

class SearchScreen extends StatefulWidget {
  // Si se pasa un supermercado, la búsqueda se limita a sus productos
  // y muestra el precio en esa tienda.
  final int? supermercadoId;
  final String? supermercadoNombre;

  const SearchScreen({super.key, this.supermercadoId, this.supermercadoNombre});

  @override
  State<SearchScreen> createState() => _SearchScreenState();
}

class _SearchScreenState extends State<SearchScreen> {
  final _controller = TextEditingController();
  Timer? _debounce;
  List<Map<String, dynamic>> _resultados = [];
  bool _buscando = false;
  String? _error;
  String _query = '';
  int _searchGeneration = 0;

  @override
  void dispose() {
    _debounce?.cancel();
    _controller.dispose();
    super.dispose();
  }

  void _onQueryChanged(String input) {
    final query = input.trim();
    if (query == _query) {
      // The clear button follows the raw text, even if only spaces changed.
      setState(() {});
      return;
    }
    _debounce?.cancel();
    final generation = ++_searchGeneration;
    setState(() {
      _query = query;
      _resultados = [];
      _buscando = query.length >= 2;
      _error = null;
    });
    if (!_buscando) return;
    _debounce = Timer(const Duration(milliseconds: 350), () {
      _buscar(query, generation);
    });
  }

  bool _isCurrent(int generation) => mounted && generation == _searchGeneration;

  Future<void> _buscar(String query, int generation) async {
    if (!_isCurrent(generation)) return;
    try {
      final service = context.read<ProductosService>();
      final resultados = await service.buscar(
        query,
        supermercadoId: widget.supermercadoId,
      );
      if (!_isCurrent(generation)) return;
      setState(() {
        _resultados = resultados;
        _buscando = false;
      });
    } on ApiException catch (e) {
      if (!_isCurrent(generation)) return;
      setState(() {
        _error = e.code == 'QUERY_CORTA' ? null : 'Error al buscar';
        _buscando = false;
      });
    } catch (_) {
      if (!_isCurrent(generation)) return;
      setState(() {
        _error = 'Error al buscar';
        _buscando = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: TextField(
          controller: _controller,
          autofocus: true,
          onChanged: _onQueryChanged,
          decoration: InputDecoration(
            hintText: widget.supermercadoNombre != null
                ? 'Buscar en ${widget.supermercadoNombre}...'
                : 'Buscar producto o marca...',
            border: InputBorder.none,
          ),
        ),
        actions: [
          if (_controller.text.isNotEmpty)
            IconButton(
              icon: const Icon(Icons.clear),
              tooltip: 'Borrar búsqueda',
              onPressed: () {
                _controller.clear();
                _onQueryChanged('');
              },
            ),
        ],
      ),
      body: _buildBody(),
    );
  }

  Widget _buildBody() {
    if (_error != null) {
      return Center(child: Text(_error!));
    }
    if (_buscando) {
      return const Center(child: CircularProgressIndicator());
    }
    if (_query.length < 2) {
      return const Center(
        child: Padding(
          padding: EdgeInsets.all(24),
          child: Text(
            'Escribe al menos 2 caracteres para buscar',
            textAlign: TextAlign.center,
          ),
        ),
      );
    }
    if (_resultados.isEmpty) {
      return const Center(
        child: Padding(
          padding: EdgeInsets.all(24),
          child: Text('No se han encontrado productos'),
        ),
      );
    }

    return ListView.builder(
      itemCount: _resultados.length,
      itemBuilder: (context, index) {
        final p = _resultados[index];
        final fotoUrl = ApiClient.imageUrl(p['foto_url'] as String?);
        return ListTile(
          leading: ClipRRect(
            borderRadius: BorderRadius.circular(8),
            child: SizedBox(
              width: 48,
              height: 48,
              child: fotoUrl != null
                  ? Image.network(
                      fotoUrl,
                      fit: BoxFit.cover,
                      errorBuilder: (_, __, ___) => const ColoredBox(
                        color: Color(0x11000000),
                        child: Icon(Icons.shopping_basket_outlined),
                      ),
                    )
                  : const ColoredBox(
                      color: Color(0x11000000),
                      child: Icon(Icons.shopping_basket_outlined),
                    ),
            ),
          ),
          title: Text(p['nombre'] as String),
          subtitle: Text(
            p['precio_actual'] != null
                ? '${p['marca']} · ${p['tamano']} · ${p['precio_actual']} €'
                : '${p['marca']} · ${p['tamano']}',
          ),
          trailing: p['valoracion_media'] != null
              ? Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(Icons.star, size: 16, color: Colors.amber),
                    Text(' ${p['valoracion_media']}'),
                  ],
                )
              : null,
          onTap: () {
            Navigator.push(
              context,
              MaterialPageRoute(
                builder: (_) =>
                    ProductDetailScreen(productoId: p['id'] as String),
              ),
            );
          },
        );
      },
    );
  }
}
